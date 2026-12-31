import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

describe("F07 independent security scanners", () => {
  const root = path.resolve(import.meta.dirname, "..");
  it("runs all scanners on the exact allowlisted integration, release candidates, F07 residual and main refs with no credentials", () => {
    const source = fs.readFileSync(path.join(root, ".github/workflows/v1-security-scanners.yml"), "utf8");
    const workflow = YAML.parse(source);
    expect(workflow.on).toEqual({
      push: {
        branches: ["integration/master-30-frentes", "release/lote1-f07-central-audit", "release/lote2-candidate", "release/lote3-candidate", "release/lote4-candidate", "release/f07-central-residual-20261231", "main"],
      },
    });
    expect(workflow.permissions).toEqual({ contents: "read" });
    const job = workflow.jobs.scan;
    expect(job.strategy["fail-fast"]).toBe(false);
    expect(job.strategy.matrix.scanner).toEqual(["gitleaks", "semgrep", "checkov"]);
    expect(job.steps[0].uses).toMatch(/^actions\/checkout@[a-f0-9]{40}$/);
    expect(job.steps[0].with).toEqual({ ref: "${{ github.sha }}", "persist-credentials": false, "fetch-depth": 0 });
    expect(source).not.toMatch(/continue-on-error|secrets\s*\.|pull_request_target/);
    expect(source).toContain("scripts/security/v1-scanners.py");
  });
  it("fixes scanner images and keeps analysis containers offline and read-only", () => {
    const source = fs.readFileSync(path.join(root, "scripts/security/v1-scanners.py"), "utf8");
    expect(source.match(/@sha256:[0-9a-f]{64}/g)).toHaveLength(3);
    for (const guard of ["--network=none", "--read-only", "--cap-drop=ALL", "no-new-privileges", ":/repo:ro", "--metrics=off", "--skip-download", "--redact=100"])
      expect(source).toContain(guard);
    expect(source).not.toContain("--soft-fail");
  });
});
