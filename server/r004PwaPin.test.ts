import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(new URL("../.github/workflows/r004-mysql-homologation.yml", import.meta.url), "utf8");

describe("R004 PWA candidate identity", () => {
  it("uses one immutable Mobile SHA for checkout, guards and evidence", () => {
    const pins = workflow.match(/^\s*EXPECTED_MOBILE_SHA:\s*[a-f0-9]{40}\s*$/gm);
    expect(pins).toHaveLength(1);
    expect(workflow).toContain('ref: ${{ env.EXPECTED_MOBILE_SHA }}');
    const guard = 'test "$(git -C .r004-mobile rev-parse HEAD)" = "$EXPECTED_MOBILE_SHA"';
    expect(workflow.split(guard)).toHaveLength(3);
    expect(workflow.indexOf(guard)).toBeLessThan(workflow.indexOf("npm ci --ignore-scripts"));
    expect(workflow).toContain('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"');
    expect(workflow).toContain('[[ "${EXPECTED_MOBILE_SHA:-}" =~ ^[0-9a-f]{40}$ ]]');
  });

  it("emits the candidate pair only after every real browser marker and checked-out identity", () => {
    const result = workflow.indexOf("AXD_PWA_CANDIDATE_PAIR_PASS");
    expect(result).toBeGreaterThan(0);
    for (const marker of ["AXD_CLOSURE_FORM_PASS", "AXD_FIELD_UI_CYCLE_PASS", "AXD_LOST_ACK_NO_REPLAY_PASS"]) {
      const check = workflow.indexOf("grep -Fxq '" + marker + "'");
      expect(check).toBeGreaterThan(0);
      expect(check).toBeLessThan(result);
    }
    expect(workflow.lastIndexOf('test "$(git -C .r004-mobile rev-parse HEAD)" = "$EXPECTED_MOBILE_SHA"')).toBeLessThan(result);
    expect(workflow).toContain('"$GITHUB_SHA" "$EXPECTED_MOBILE_SHA"');
  });
});

describe("R004 ephemeral MySQL credentials", () => {
  it("generates in-run credentials, binds MySQL to loopback and preserves the real test gate", () => {
    const run = workflow.slice(workflow.indexOf("- name: R004 integration against disposable MySQL"));
    expect(workflow).not.toMatch(/^\s*MYSQL_(?:ROOT_PASSWORD|PASSWORD):/m);
    expect(workflow).not.toContain("job.services.mysql");
    expect(run.match(/openssl rand -hex 32/g)).toHaveLength(2);
    expect(run).toContain("--publish 127.0.0.1::3306");
    expect(run).toContain("trap cleanup EXIT");
    expect(run).toContain("mysql:8.4");
    expect(run).toContain("--env MYSQL_DATABASE=dispatch_r004_homologation --env MYSQL_USER=r004_test");
    expect(run).toContain('-u r004_test -D dispatch_r004_homologation');
    const url = run.indexOf('export AXE_R004_MYSQL_TEST_DATABASE_URL=');
    const shared = run.indexOf('export DATABASE_URL="$AXE_R004_MYSQL_TEST_DATABASE_URL"');
    const tests = run.indexOf('corepack pnpm exec vitest run');
    expect(url).toBeGreaterThan(0);
    expect(shared).toBeGreaterThan(url);
    expect(tests).toBeGreaterThan(shared);
    expect(run).toContain("::add-mask::");
    expect(run).toContain("AXD_PWA_CANDIDATE_PAIR_PASS");
  });
});
