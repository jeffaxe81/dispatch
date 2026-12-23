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
