import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { describe, it } from "vitest";

const workflows = {
  "manual316-captures": "AXD_316_CAPTURE_BATCH2_PASS",
  "incident-cursor-pwa-https": "AXD_265_CURSOR_HTTPS_PASS",
  "tenant-pwa-https": "AXD_253_TENANT_HTTPS_PASS",
  "gps-pwa-https": "AXD_PWA_GPS_HTTPS_SEQUENCE_REPLAY_PASS",
};

describe("isolated browser MySQL credentials (#297 D4)", () => {
  for (const [name, marker] of Object.entries(workflows)) {
    const yaml = readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");
    it(`${name}: generates and masks credentials, authenticates readiness, preserves test gate`, () => {
      assert.ok(!/^\s*MYSQL_(?:ROOT_PASSWORD|PASSWORD):/m.test(yaml), "fixed MySQL credential");
      assert.ok(!yaml.includes("job.services.mysql"));
      const run = yaml.slice(yaml.indexOf('root_password="$(openssl rand -hex 32)"'));
      assert.ok(run.startsWith('root_password='));
      assert.equal(run.match(/openssl rand -hex 32/g)?.length, 2);
      for (const required of [
        "::add-mask::", "--publish 127.0.0.1::3306", "mysql:8.4",
        "trap cleanup EXIT", "--env MYSQL_ROOT_PASSWORD --env MYSQL_PASSWORD",
        '-u r004_test -D dispatch_r004_homologation', 'test "$ready" = true',
        'export DATABASE_URL="$AXE_R004_MYSQL_TEST_DATABASE_URL"',
      ]) assert.ok(run.includes(required), required);
      const tests = run.indexOf("corepack pnpm exec vitest run");
      assert.ok(tests > run.indexOf('export DATABASE_URL='));
      assert.ok(run.indexOf(marker) > tests);
    });
  }
});
