import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const root = path.resolve(import.meta.dirname, "..");
const workflowPath = path.join(root, ".github/workflows/quality.yml");
const workflowSource = fs.existsSync(workflowPath)
  ? fs.readFileSync(workflowPath, "utf8")
  : "";
const workflow = workflowSource ? YAML.parse(workflowSource) : {};
const qualityJob = workflow.jobs?.quality;
const steps = qualityJob?.steps ?? [];

describe("workflow de qualidade do GitHub", () => {
  it("existe e é um YAML válido", () => {
    expect(
      fs.existsSync(workflowPath),
      "Crie .github/workflows/quality.yml",
    ).toBe(true);
    expect(workflow.name).toBe("Qualidade");
  });

  it("valida PRs empilhadas D-012I/J e push da série J, mantendo execução manual", () => {
    expect(workflow.on).toEqual({
      pull_request: { branches: ["main", "feat/d012i-*", "feat/d012j-*"] },
      push: { branches: ["main", "feat/d012j-*", "integration/master-30-frentes"] },
      workflow_dispatch: { inputs: { reconcile_r7: {
        description: "Gerar proposta R7 de lockfile sem publicar alterações",
        type: "boolean", default: false,
      } } },
    });
  });

  it("usa permissões mínimas, concorrência cancelável e timeout", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency).toEqual({
      group: "quality-${{ github.workflow }}-${{ github.ref }}",
      "cancel-in-progress": true,
    });
    expect(qualityJob?.["runs-on"]).toBe("ubuntu-latest");
    expect(qualityJob?.["timeout-minutes"]).toBe(20);
  });

  it("fixa ações oficiais por SHA completo e prepara Node 24 sem cache", () => {
    const actionSteps = steps.filter((step: { uses?: string }) => step.uses);
    expect(actionSteps.map((step: { uses: string }) => step.uses)).toEqual([
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
    ]);
    for (const step of actionSteps) {
      expect(step.uses).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    }

    const checkout = actionSteps[0];
    expect(checkout.with).toEqual({
      ref: "${{ github.sha }}",
      "persist-credentials": false,
    });

    const setupNode = actionSteps[1];
    expect(setupNode.with).toEqual({
      "node-version": 24,
      "package-manager-cache": false,
    });
    expect(workflowSource).toContain("# v7.0.1");
    expect(workflowSource).toContain("# v7.0.0");
  });

  it("executa os portões locais na ordem segura", () => {
    const commands = steps
      .filter((step: { run?: string }) => step.run)
      .map((step: { run: string }) => step.run);

    expect(commands).toHaveLength(12);
    expect(commands.slice(0, 7)).toEqual([
      "corepack enable",
      "corepack pnpm install --frozen-lockfile",
      "git diff --exit-code -- package.json pnpm-lock.yaml pnpm-workspace.yaml",
      "corepack pnpm security:check",
      "corepack pnpm check",
      "corepack pnpm test",
      "corepack pnpm readiness:dispatch",
    ]);
    expect(commands[7]).toContain("node --test scripts/quality/phase-handoff-audit.nodecheck.mjs");
    expect(commands[7]).toContain("node scripts/quality/phase-handoff-audit.mjs");
    expect(commands.slice(8, 11)).toEqual([
      "node --test scripts/inventory-external-preflight.test.mjs scripts/inventory-workflow-safety.test.mjs scripts/visual-homologation-safety.test.mjs",
      "node --test scripts/gps-retention-preview.test.mjs",
      "corepack pnpm build",
    ]);
    expect(commands[11]).toContain("docker compose config");
    expect(commands[11]).toContain("docker compose build app migrate");
  });

  it("não usa segredos, integração, escrita ou entrega", () => {
    expect(workflowSource).not.toMatch(/\bsecrets\s*\./i);
    expect(workflowSource).not.toContain("test:integration");
    expect(workflowSource).not.toMatch(/\b(write|deploy|publish)\b/i);
    expect(workflowSource).not.toContain("pull_request_target");
  });
});

describe("isolated MySQL authentication gates on the integration branch", () => {
  it.each([
    ["mobile-auth-mysql.yml", "dispatch_mobile_auth_ci", "scripts/security/mobile-auth-mysql-smoke.ts"],
    ["local-auth-session-mysql.yml", "dispatch_auth_ci", "scripts/security/session-mysql-smoke.ts"],
  ])("%s runs authenticated-session regressions before integration", (file, db, smoke) => {
    const source = fs.readFileSync(path.join(root, ".github/workflows", file), "utf8");
    const config = YAML.parse(source);
    expect(config.on.push.branches).toContain("integration/master-30-frentes");
    expect(config.on.push.paths).toContain(smoke);
    expect(config.permissions).toEqual({ contents: "read" });
    if (file === "mobile-auth-mysql.yml") expect(config.concurrency["cancel-in-progress"]).toBe(false);
    const job = Object.values(config.jobs)[0] as {
      env: Record<string, string>;
      services: { mysql: { image: string } };
      steps: Array<{ uses?: string; with?: Record<string, unknown>; run?: string }>;
    };
    expect(job.services.mysql.image).toBe("mysql:8.4");
    expect(job.env.DATABASE_URL).toContain("127.0.0.1:3306/" + db);
    expect(job.env.NODE_ENV).toBe("test");
    expect(job.steps.find(step => step.uses?.startsWith("actions/checkout@"))?.with?.["persist-credentials"]).toBe(false);
    expect(job.steps.some(step => step.run?.includes(smoke))).toBe(true);
    expect(source).not.toMatch(/\bsecrets\s*\./i);
  });
});
