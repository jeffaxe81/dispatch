import { mkdtemp, mkdir, rm, symlink, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli, writeOperationReport, type RecoveryCliOperations } from "./cli";

describe("recovery CLI", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "dispatch-recovery-cli-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function operations(): RecoveryCliOperations {
    return {
      backup: vi.fn(async () => ({
        runId: "d005-cli-backup",
        outcome: "complete",
      })),
      restore: vi.fn(async () => ({
        runId: "d005-cli-restore",
        outcome: "approved",
      })),
      verify: vi.fn(async () => ({
        runId: "d005-cli-verify",
        outcome: "approved",
      })),
    };
  }

  it("offers only backup, restore and verify commands", async () => {
    const help = await runCli(["--help"], {}, operations());
    const rejected = await runCli(["delete"], {}, operations());

    expect(help).toMatchObject({ code: 0, stderr: "" });
    expect(help.stdout).toContain("backup | restore | verify");
    expect(rejected).toMatchObject({ code: 2, stdout: "" });
    expect(rejected.stderr).toContain("invalid recovery command");
  });

  it("parses an absolute backup destination and emits only sanitized progress", async () => {
    const fake = operations();

    const result = await runCli(
      [
        "backup",
        "--",
        "--output",
        root,
        "--source-label",
        "homologacao-controlada",
      ],
      { DATABASE_URL: "mysql://user:database-secret@db.test/source" },
      fake
    );

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(
      /^run=d005-cli-backup stage=backup elapsed_ms=\d+ outcome=complete\n$/
    );
    expect(result.stdout).not.toMatch(/database-secret|mysql:\/\//);
    expect(fake.backup).toHaveBeenCalledWith({
      outputRoot: root,
      sourceLabel: "homologacao-controlada",
      env: { DATABASE_URL: "mysql://user:database-secret@db.test/source" },
    });
  });

  it("rejects relative paths and unknown flags before an operation runs", async () => {
    const fake = operations();

    const relative = await runCli(
      ["restore", "--package", "relative/package"],
      {},
      fake
    );
    const unknown = await runCli(
      ["verify", "--package", root, "--delete", "yes"],
      {},
      fake
    );

    expect(relative.code).toBe(2);
    expect(unknown.code).toBe(2);
    expect(fake.restore).not.toHaveBeenCalled();
    expect(fake.verify).not.toHaveBeenCalled();
  });

  it("rejects a symlinked package root", async () => {
    const realPackage = join(root, "real-package");
    const linkedPackage = join(root, "linked-package");
    await mkdir(realPackage);
    await symlink(realPackage, linkedPackage, "dir");
    const fake = operations();

    const result = await runCli(
      ["restore", "--package", linkedPackage],
      {},
      fake
    );

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("package path must not use symlinks");
    expect(fake.restore).not.toHaveBeenCalled();
  });

  it("prints a sanitized failure and returns non-zero", async () => {
    const packageRoot = join(root, "package");
    await mkdir(packageRoot);
    const fake = operations();
    vi.mocked(fake.restore).mockRejectedValueOnce(
      new Error(
        "mysql://target:database-secret@db.test/dispatch_recovery_d005 token=secret"
      )
    );

    const result = await runCli(
      ["restore", "--package", packageRoot],
      {
        RECOVERY_TARGET_DATABASE_URL:
          "mysql://target:database-secret@db.test/dispatch_recovery_d005",
        RECOVERY_TARGET_FORGE_API_KEY: "target-storage-secret",
      },
      fake
    );

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("recovery failed:");
    expect(result.stderr).not.toMatch(
      /database-secret|target-storage-secret|token=secret|mysql:\/\//
    );
  });
  it("writes complete JSON and removes temporary directories", async () => {
    await writeOperationReport(root, "verify", { status: "approved" });
    const reports = join(root, "reports");
    expect(JSON.parse(await readFile(join(reports, "verify-report.json"), "utf8"))).toEqual({ status: "approved" });
    expect(await readdir(reports)).toEqual(["verify-report.json"]);
  });
  it("isolates concurrent report writes", async () => {
    await Promise.all(Array.from({length: 12}, (_, id) => writeOperationReport(root, "restore", { id })));
    const reports = join(root, "reports");
    const result = JSON.parse(await readFile(join(reports, "restore-report.json"), "utf8"));
    expect(Number.isInteger(result.id)).toBe(true);
    expect(result.id).toBeGreaterThanOrEqual(0);
    expect(result.id).toBeLessThan(12);
    expect(await readdir(reports)).toEqual(["restore-report.json"]);
  });
  it("rejects symlinked report directories without touching their contents", async () => {
    const target = join(root, "external");
    await mkdir(target);
    await writeFile(join(target, "verify-report.json"), "sentinel");
    await symlink(target, join(root, "reports"), "dir");
    await expect(writeOperationReport(root, "verify", {})).rejects.toThrow();
    expect(await readFile(join(target, "verify-report.json"), "utf8")).toBe("sentinel");
  });
  it("cleans temporary files when report publication fails", async () => {
    const reports = join(root, "reports");
    await mkdir(join(reports, "restore-report.json"), { recursive: true });
    await expect(writeOperationReport(root, "restore", {})).rejects.toThrow();
    expect(await readdir(reports)).toEqual(["restore-report.json"]);
  });
});
