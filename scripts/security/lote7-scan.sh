#!/usr/bin/env bash
# Lote 7: run on a clean disposable checkout, with trusted scanner binaries installed.
set -Eeuo pipefail
umask 077
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
OUT=$(mktemp -d "${TMPDIR:-/tmp}/axe-lote7.XXXXXXXX")
printf 'Private evidence: %s\n' "$OUT"
git rev-parse HEAD > "$OUT/commit.txt"
if ! shallow=$(git rev-parse --is-shallow-repository) ||
  ! worktree_status=$(git status --porcelain); then
  echo 'BLOCKED: unable to verify checkout state' >&2
  exit 2
fi
if [[ $shallow != false || -n $worktree_status ]]; then
  echo 'BLOCKED: full, clean checkout required' >&2
  exit 2
fi
printf 'gate\tstatus\texit\n' > "$OUT/status.tsv"
failed=0
run() {
  local gate=$1 rc=0; shift
  "$@" > "$OUT/$gate.log" 2>&1 || rc=$?
  if ((rc == 0)); then
    printf '%s\tPASS\t0\n' "$gate" >> "$OUT/status.tsv"
  else
    printf '%s\tFAIL\t%s\n' "$gate" "$rc" >> "$OUT/status.tsv"
    failed=1
  fi
}
for tool in gitleaks semgrep checkov; do
  if ! command -v "$tool" >/dev/null; then
    printf '%s\tBLOCKED\t127\n' "$tool" >> "$OUT/status.tsv"
    failed=1
  else
    run "$tool-version" "$tool" --version
    case "$tool" in
      gitleaks) run gitleaks gitleaks git --redact=100 --exit-code 1 --report-format json --report-path "$OUT/gitleaks.json" --log-opts=HEAD . ;;
      semgrep) run semgrep semgrep scan --config p/default --metrics=off --strict --error --json --output "$OUT/semgrep.json" . ;;
      checkov) run checkov env -u BC_API_KEY -u PRISMA_API_URL -u PRISMA_API_KEY checkov -d . --framework dockerfile github_actions terraform kubernetes helm cloudformation --skip-download --compact --output json ;;
    esac
  fi
done
(cd "$OUT" && sha256sum -- *.txt *.tsv *.log *.json 2>/dev/null > SHA256SUMS) || {
  (cd "$OUT" && find . -maxdepth 1 -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
}
cat "$OUT/status.tsv"
echo 'Review scan scope, skipped files and false positives before approval. Do not upload raw logs.'
exit "$failed"
