import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const root = path.resolve(import.meta.dirname, "..");
const workflowPath = path.join(root, ".github/workflows/v1-gps-load-mysql.yml");
const testPath = path.join(root, "server/f283GpsLoad.integration.test.ts");
const workflowSource = fs.existsSync(workflowPath) ? fs.readFileSync(workflowPath, "utf8") : "";
const testSource = fs.existsSync(testPath) ? fs.readFileSync(testPath, "utf8") : "";
const workflow = workflowSource ? YAML.parse(workflowSource) : {};
const job = workflow.jobs?.["gps-load"];
const steps: { uses?: string; with?: Record<string, unknown>; run?: string }[] = job?.steps ?? [];
const runScripts = steps.map(step => step.run ?? "").join("\n");

describe("F283 — gate isolado de carga GPS (MySQL 8.4)", () => {
  it("existe, é YAML válido e só roda na branch de integração autorizada", () => {
    expect(fs.existsSync(workflowPath)).toBe(true);
    expect(workflow.name).toBe("F283 GPS load and recovery MySQL 8.4 (isolated)");
    expect(workflow.on.push.branches).toEqual(["integration/master-30-frentes"]);
    expect(workflow.on.push.paths).toEqual(expect.arrayContaining([
      "server/f283GpsLoad.integration.test.ts", "server/f283LoadMetrics.ts",
      "server/test/r004HttpProbe.ts", "server/dbLegacy.ts", "drizzle/**",
      ".github/workflows/v1-gps-load-mysql.yml",
    ]));
    // workflow_dispatch without inputs keeps Checkov CKV_GHA_7 satisfied.
    expect(workflow.on.workflow_dispatch).toEqual({});
    expect(workflow.on.pull_request).toBeUndefined();
    expect(job.if).toBe("github.ref == 'refs/heads/integration/master-30-frentes'");
  });

  it("usa permissões mínimas, concorrência cancelável e timeout", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency).toEqual({
      group: "v1-gps-load-${{ github.workflow }}-${{ github.ref }}",
      "cancel-in-progress": true,
    });
    expect(job["runs-on"]).toBe("ubuntu-latest");
    expect(job["timeout-minutes"]).toBe(30);
  });

  it("fixa ações por SHA completo e prepara Node 24 sem cache", () => {
    const actionSteps = steps.filter(step => step.uses);
    expect(actionSteps.map(step => step.uses)).toEqual([
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
    ]);
    expect(actionSteps[0].with).toEqual({ ref: "${{ github.sha }}", "persist-credentials": false });
    expect(actionSteps[1].with).toEqual({ "node-version": 24, "package-manager-cache": false });
    expect(runScripts).toContain("corepack pnpm install --frozen-lockfile");
    expect(runScripts).toContain("vitest run --config vitest.integration.config.ts server/f283GpsLoad.integration.test.ts");
  });

  it("provisiona MySQL 8.4 descartável com r004_test e credenciais de laboratório", () => {
    const mysql = job.services?.mysql;
    expect(mysql.image).toBe("mysql:8.4");
    expect(mysql.env).toEqual({
      MYSQL_ROOT_PASSWORD: "ci-only-disposable-f283-root",
      MYSQL_DATABASE: "dispatch_r004_homologation",
      MYSQL_USER: "r004_test",
      MYSQL_PASSWORD: "f283-ci-disposable-user",
    });
    expect(mysql.ports).toEqual(["3306:3306"]);
    expect(mysql.options).toContain("--health-cmd=\"mysqladmin ping");
    const env = job.env as Record<string, string>;
    expect(env.CI).toBe("true");
    expect(env.AXE_RUNTIME_ENV).toBe("homologation");
    expect(env.AXE_F283_LOAD_TESTS).toBe("true");
    expect(env.AXE_F283_MYSQL_ROOT_PASSWORD).toBe(mysql.env.MYSQL_ROOT_PASSWORD);
    expect(env.DATABASE_URL).toBe(
      "mysql://r004_test:f283-ci-disposable-user@127.0.0.1:3306/dispatch_r004_homologation");
    expect(env.AXE_R004_MYSQL_TEST_DATABASE_URL).toBe(env.DATABASE_URL);
    for (const name of ["JWT_SECRET", "LOCAL_AUTH_BOOTSTRAP_USERNAME", "LOCAL_AUTH_BOOTSTRAP_PASSWORD"]) {
      expect(env[name]?.length).toBeGreaterThan(0);
    }
  });

  it("exige cada marcador emitido pelo teste real e vincula o resultado ao SHA executado", () => {
    const markers = [
      "AXD_F283_SUSTAINED_LOAD_PASS", "AXD_F283_DB_SATURATION_PASS", "AXD_F283_BURST_LOAD_PASS",
      "AXD_F283_SEQUENCE_INVARIANTS_PASS", "AXD_F283_SEQUENCE_SAFETY_PASS",
      "AXD_F283_INSTANCE_RECOVERY_PASS", "AXD_F283_DB_UNAVAILABLE_RECOVERY_PASS",
      "AXD_F283_QUOTA_PASS", "AXD_F283_FINAL_INVARIANTS_PASS",
    ];
    for (const marker of markers) {
      expect(runScripts).toContain(`grep -Fxq '${marker}'`);
      // The test must emit the marker through console.log, not a description.
      expect(testSource).toContain(`console.log("${marker}");`);
    }
    expect(runScripts).toContain("AXD_F283_LOAD_METRICS");
    expect(runScripts.match(/test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"/g)).toHaveLength(2);
    expect(runScripts).toContain("sed -E 's/\\x1B\\[[0-9;]*[[:alpha:]]//g;s/\\r$//'");
  });

  it("mantém o teste inerte fora do laboratório e sem expurgo ou escrita de produção", () => {
    expect(testSource).toContain('const enabled = process.env.AXE_F283_LOAD_TESTS === "true";');
    expect(testSource).toContain("describe.skipIf(!enabled)");
    expect(testSource).toContain('url.hostname !== "127.0.0.1"');
    expect(testSource).toContain('url.pathname !== "/dispatch_r004_homologation"');
    expect(testSource).toContain('decodeURIComponent(url.username) !== "r004_test"');
    expect(testSource).toContain("Number(tables[0].n) !== 0");
    expect(testSource).toContain('WHERE USER = \'r004_test\'');
    for (const forbidden of ["DELETE FROM", "TRUNCATE", "DROP TABLE", "recordTeamLocation("]) {
      expect(testSource).not.toContain(forbidden);
    }
  });
});
