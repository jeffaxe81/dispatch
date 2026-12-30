import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { parse } from "yaml";

const workflow = parse(readFileSync(new URL("../.github/workflows/inventory-external-homologation.yml", import.meta.url), "utf8"));
const job = workflow.jobs.homologation;
const steps = job.steps;

test("keeps the external homologation token away from checkout, install and artifact publication", () => {
  assert.ok(!Object.hasOwn(job.env ?? {}, "HOMOLOGATION_AUTH_TOKEN"));
  const tokenSteps = steps.filter(step => Object.hasOwn(step.env ?? {}, "HOMOLOGATION_AUTH_TOKEN"));
  assert.deepEqual(tokenSteps.map(step => step.name), [
    "Validar configuração de homologação",
    "Validar destinos e aprovação offline",
    "Executar homologação externa",
  ]);
  assert.ok(tokenSteps.every(step => step.env.HOMOLOGATION_AUTH_TOKEN === "${{ secrets.HOMOLOGATION_AUTH_TOKEN }}"));
});
test("requires explicit approval before repository checkout and dependency installation", () => {
  assert.equal(steps[0].name, "Validar confirmação explícita");
  assert.equal(steps[0].shell, "bash");
  for (const [approval, expected] of [["", 1], ["yes", 1], ["AUTHORIZE_INVENTORY_HOMOLOGATION", 0]]) {
    const result = spawnSync("bash", ["-c", steps[0].run], {
      env: { PATH: process.env.PATH, HOMOLOGATION_EXECUTION_APPROVAL: approval },
      encoding: "utf8",
      timeout: 3000,
    });
    assert.equal(result.status, expected);
  }
  assert.equal(job.if, "github.ref == 'refs/heads/main'");
  assert.equal(job.environment, "homologation");
});
test("checkout does not persist GitHub credentials", () => {
  const checkout = steps.find(step => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with["persist-credentials"], false);
});
