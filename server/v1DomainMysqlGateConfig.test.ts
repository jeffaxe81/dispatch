import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

const workflowDir = path.resolve(import.meta.dirname, "../.github/workflows");
const load = (file: string) => {
  const filename = path.join(workflowDir, file);
  expect(fs.existsSync(filename), `Missing integration gate: ${file}`).toBe(true);
  return YAML.parse(fs.readFileSync(filename, "utf8"));
};

describe("V1.0 domain MySQL gates", () => {
  const cases = [
    {
      caller: "v1-sla-mysql.yml", original: "sla-mysql-homologation.yml",
      job: "mysql-sla", featurePr: ["main", "feat/d012i-*", "feat/d012j-*"],
      paths: ["server/workflow/**", "vitest.sla-mysql*.ts", "tsconfig.sla-mysql.json"],
    },
    {
      caller: "v1-integration-outbox-mysql.yml", original: "integration-outbox-mysql-homologation.yml",
      job: "integration-outbox-mysql", featurePr: ["main", "feat/d012j-*"],
      paths: ["server/integration*", "server/zz*Integration*.mysql-homologation.ts",
        "vitest.integration-outbox-mysql.config.ts", "tsconfig.integration-outbox-mysql.json"],
    },
  ];

  for (const spec of cases) {
    it(`runs ${spec.original} on relevant integration changes without weakening existing triggers`, () => {
      const original = load(spec.original);
      const caller = load(spec.caller);
      expect(original.on.pull_request.branches).toEqual(spec.featurePr);
      expect(original.on.push).toEqual({ branches: ["feat/d012j-*"] });
      expect(original.on.workflow_dispatch).toEqual({});
      expect(original.on.workflow_call).toEqual({});
      expect(Object.keys(caller.on)).toEqual(["push"]);
      expect(caller.on.push.branches).toEqual(["integration/master-30-frentes"]);
      expect(caller.on.push.paths).toEqual(expect.arrayContaining([
        ...spec.paths, "drizzle/**", "server/dbLegacy.ts", "server/db.ts",
        "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
        `.github/workflows/${spec.original}`, `.github/workflows/${spec.caller}`,
      ]));
      expect(caller.on.push.paths).not.toContain("docs/**");
      expect(caller.on.push.paths).not.toContain("**");
      expect(caller.permissions).toEqual({ contents: "read" });
      expect(Object.values(caller.jobs)).toEqual([{ uses: `./.github/workflows/${spec.original}` }]);
      expect(original.permissions).toEqual({ contents: "read" });
      const job = original.jobs[spec.job];
      expect(job.services.mysql.image).toBe("mysql:8.4");
      expect(job.env.NODE_ENV).toBe("test");
      expect(job.env.AXE_RUNTIME_ENV).toBe("homologation");
      expect(job.steps[0].with.ref).toBe("${{ github.sha }}");
      expect(job.steps.some((step: { run?: string }) => step.run?.includes("frozen-lockfile"))).toBe(true);
      expect(job.steps.some((step: { run?: string }) => step.run?.includes("test:sla-mysql") || step.run?.includes("vitest.integration-outbox-mysql.config.ts"))).toBe(true);
    });
  }
});
