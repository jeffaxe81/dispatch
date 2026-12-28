"""F07: execute pinned scanners without network or raw scan output."""
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

IMAGES = {
    "gitleaks": "ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:b109bc5f8f76a38196a3e413704fc5b9e3c32360bce4e4b603bd6f45b3721dbb",
    "semgrep": "semgrep/semgrep:1.190.0@sha256:0c0fe9fef107f51e1f5b14be4214f6763da376af817efef17e30a859671dbdf9",
    "checkov": "bridgecrew/checkov:3.4.18@sha256:cdbc87a62e309b455c7913ef7118c8dcd4660c1ba46baade6da56bfb5c33a156",
}
RULES = "bcee624f7732fd29d7fea9a3256a4aa9d3a9bbe3"
ROOT = Path(__file__).resolve().parents[2]


def safe_id(value):
    if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,240}", value):
        return value
    return "unavailable"


def safe_path(value):
    if not isinstance(value, str):
        return "unavailable"
    value = value.removeprefix("/repo/").removeprefix("./").removeprefix("/")
    if re.fullmatch(r"[A-Za-z0-9_./@+-]{1,300}", value) and ".." not in value.split("/"):
        return value
    return "unavailable"


def location(rule, file, line, commit=None):
    item = {"rule": safe_id(rule), "file": safe_path(file),
            "line": line if type(line) is int and line > 0 else 0}
    if isinstance(commit, str) and re.fullmatch(r"[a-f0-9]{40}", commit):
        item["commit"] = commit
    return item


def summarize(scanner, data, returncode):
    """Never copy raw messages, snippets, secret values, or scanner stderr."""
    findings, errors, coverage = [], 0, None
    if scanner == "gitleaks":
        if not isinstance(data, list):
            raise ValueError("invalid gitleaks report")
        for match in data:
            findings.append(location(match["RuleID"], match["File"], match["StartLine"], match.get("Commit")))
    elif scanner == "semgrep":
        for match in data["results"]:
            findings.append(location(match["check_id"], match["path"], match["start"]["line"]))
        errors = len(data["errors"])
        coverage = len(data["paths"]["scanned"])
        if coverage == 0:
            errors += 1
    elif scanner == "checkov":
        reports = data if isinstance(data, list) else [data]
        coverage = 0
        if {r["check_type"] for r in reports} != {"dockerfile", "github_actions"}:
            errors += 1
        for report in reports:
            summary = report["summary"]
            coverage += summary["passed"] + summary["failed"]
            errors += summary["parsing_errors"]
            if summary["passed"] + summary["failed"] == 0:
                errors += 1
            failed = report["results"]["failed_checks"]
            if len(failed) != summary["failed"]:
                errors += 1
            for match in failed:
                findings.append(location(match["check_id"], match["file_path"], match["file_line_range"][0]))
    else:
        raise ValueError("unknown scanner")
    # A run that fails without findings, or emits findings despite a zero exit, is not clean.
    if returncode not in (0, 1) or (returncode == 1 and not findings):
        errors += 1
    state = "ERROR" if errors else "FINDINGS" if findings else "PASS"
    return {"scanner": scanner, "state": state, "findings": len(findings),
            "errors": errors, "coverage": coverage, "locations": findings[:200],
            "locations_truncated": len(findings) > 200}


def quiet_run(args, **kwargs):
    return subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=900, check=False, **kwargs)


def require(args):
    result = quiet_run(args)
    if result.returncode:
        raise RuntimeError("preparation failed")
    return result.stdout.decode().strip()


def scan(scanner):
    sha = require(["git", "-C", str(ROOT), "rev-parse", "HEAD"])
    if sha != os.environ["GITHUB_SHA"] or require(["git", "-C", str(ROOT), "status", "--porcelain"]):
        raise RuntimeError("candidate mismatch")
    image = IMAGES[scanner]
    require(["docker", "pull", image])
    with tempfile.TemporaryDirectory(prefix="axe-f07-") as tmp:
        args = ["docker", "run", "--rm", "--network=none", "--read-only",
                "--cap-drop=ALL", "--security-opt=no-new-privileges",
                "--tmpfs", "/tmp:rw,nosuid,nodev,size=1024m", "-e", "HOME=/tmp",
                "-v", f"{ROOT}:/repo:ro", "-w", "/repo"]
        if scanner == "gitleaks":
            if require(["git", "-C", str(ROOT), "rev-parse", "--is-shallow-repository"]) != "false":
                raise RuntimeError("incomplete history")
            args += ["-e", "GIT_CONFIG_COUNT=1", "-e", "GIT_CONFIG_KEY_0=safe.directory",
                     "-e", "GIT_CONFIG_VALUE_0=/repo", "--entrypoint", "gitleaks", image,
                     "git", "--log-opts=HEAD", "--redact=100", "--no-banner",
                     "--report-format=json", "--report-path=/dev/stdout", "/repo"]
        elif scanner == "semgrep":
            rules = Path(tmp) / "rules"
            require(["git", "init", "-q", str(rules)])
            require(["git", "-C", str(rules), "fetch", "--depth=1",
                     "https://github.com/semgrep/semgrep-rules.git", RULES])
            require(["git", "-C", str(rules), "checkout", "--detach", "FETCH_HEAD"])
            if require(["git", "-C", str(rules), "rev-parse", "HEAD"]) != RULES:
                raise RuntimeError("rules mismatch")
            args += ["-v", f"{rules}:/rules:ro", "--entrypoint", "semgrep", image,
                     "scan", "--metrics=off", "--disable-version-check", "--strict", "--error",
                     "--json", "--config", "/rules/javascript", "--config", "/rules/typescript", "."]
        else:
            args += ["--entrypoint", "checkov", image, "--directory", "/repo",
                     "--framework", "dockerfile", "github_actions", "--skip-download", "--output", "json"]
        result = quiet_run(args)
        summary = summarize(scanner, json.loads(result.stdout), result.returncode)
    summary.update({"sha": sha, "image": image})
    if scanner == "semgrep":
        summary["rules_sha"] = RULES
    return summary


def main():
    scanner = sys.argv[1] if len(sys.argv) == 2 else ""
    if scanner not in IMAGES:
        return 2
    try:
        summary = scan(scanner)
    except Exception:
        # Exception objects can contain full scanner output. Never print them.
        print(json.dumps({"scanner": scanner, "state": "ERROR", "reason": "preparation, execution or report validation failed"}))
        return 2
    print(json.dumps(summary, sort_keys=True))
    return {"PASS": 0, "FINDINGS": 1, "ERROR": 2}[summary["state"]]


if __name__ == "__main__":
    sys.exit(main())
