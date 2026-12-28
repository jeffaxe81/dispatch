import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const manifest = JSON.parse(read("package.json"));
const compose = YAML.parse(read("docker-compose.yml"));
const dockerfile = read("Dockerfile");
const qualityWorkflow = read(".github/workflows/quality.yml");

describe("empacotamento Docker para produção", () => {
  it("não envia segredos e artefatos locais para o contexto Docker", () => {
    const dockerignorePath = path.join(root, ".dockerignore");
    expect(fs.existsSync(dockerignorePath)).toBe(true);
    const dockerignore = fs.readFileSync(dockerignorePath, "utf8");
    for (const pattern of [".env", ".git", "node_modules", "dist", "coverage", ".manus-logs"]) {
      expect(dockerignore).toContain(pattern);
    }
  });

  it("padroniza o runtime Docker na mesma major de Node usada pela CI", () => {
    expect(dockerfile).toContain("node:24-bookworm-slim");
    expect(dockerfile).not.toContain("node:22-bookworm-slim");
  });

  it("mantém o workspace nos dois estágios de instalação e executa o runtime sem root", () => {
    expect(dockerfile.match(/COPY package\.json pnpm-lock\.yaml pnpm-workspace\.yaml \.\//g)).toHaveLength(2);
    const runtime = dockerfile.slice(dockerfile.indexOf(" AS runtime"));
    expect(runtime).toContain("USER node");
    expect(runtime).toContain('CMD ["node", "dist/index.js"]');
    expect(compose.services?.app?.build?.target).toBe("runtime");
  });

  it("expõe um alvo de migração explícito e reproduzível", () => {
    expect(manifest.scripts?.["db:migrate"]).toBe("drizzle-kit migrate");
    expect(dockerfile).toContain("AS migration");
    expect(dockerfile).toContain('CMD ["pnpm", "db:migrate"]');
  });

  it("mantém migração sem root e cache Corepack acessível ao executor", () => {
    const migration = dockerfile.split("FROM dependencies AS migration")[1].split("\nFROM ")[0];
    expect(dockerfile).toContain("ENV COREPACK_HOME=/opt/corepack");
    expect(migration).toContain("chown -R node:node /opt/corepack");
    expect(migration).toContain("USER node");
    expect(migration).toContain('CMD ["pnpm", "db:migrate"]');
  });

  it("separa o build da CLI de recuperação e remove gerenciadores do runtime", () => {
    const recovery = dockerfile.split("FROM dependencies AS recovery-build")[1].split("\nFROM ")[0];
    expect(recovery).toContain("pnpm exec esbuild server/recovery/cli.ts");
    expect(recovery).toContain("--outfile=/app/recovery-dist/cli.mjs");
    const runtime = dockerfile.split("FROM node:24-bookworm-slim AS runtime")[1];
    expect(runtime).toContain("RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack");
    expect(runtime).toContain('CMD ["node", "dist/index.js"]');
  });

  it("mantém o executor de recuperação isolado e sob demanda", () => {
    const recovery = compose.services?.recovery;
    expect(recovery.profiles).toEqual(["recovery"]);
    expect(recovery.build.target).toBe("recovery");
    expect(recovery.command).toEqual(["--help"]);
    expect(recovery.restart).toBe("no");
    expect(recovery.read_only).toBe(true);
    expect(recovery.cap_drop).toEqual(["ALL"]);
    expect(recovery.security_opt).toContain("no-new-privileges:true");
    expect(recovery.ports).toBeUndefined();
    expect(recovery.depends_on).toBeUndefined();
    expect(recovery.env_file).toEqual([{ path: "${RECOVERY_ENV_FILE:-.env.recovery}", required: false }]);
    expect(recovery.tmpfs).toEqual([
      "/tmp:rw,noexec,nosuid,nodev,size=128m",
      "/var/lib/mysql:rw,noexec,nosuid,nodev,size=16m",
    ]);
    const stage = dockerfile.split("FROM ${RECOVERY_MYSQL_BASE} AS recovery")[1].split("\nFROM ")[0];
    expect(stage).toContain("USER 1000:1000");
    expect(stage).toContain("rpm -e --test mysql-shell");
    expect(stage).toContain('ENTRYPOINT ["/usr/local/bin/node", "/work/cli.mjs"]');
    expect(stage).toContain('CMD ["--help"]');
  });

  it("fixa a imagem base de recuperação por digest no Dockerfile e no compose", () => {
    // Checkov CKV_DOCKER_7: a mutable tag would let an operator build the
    // recovery tool on an unreviewed base. Digest = mysql:8.4 OCI index.
    const pinned = "mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea";
    expect(dockerfile).toContain(`ARG RECOVERY_MYSQL_BASE=${pinned}\n`);
    expect(compose.services?.recovery?.build?.args?.RECOVERY_MYSQL_BASE)
      .toBe(`\${RECOVERY_MYSQL_BASE:-${pinned}}`);
  });

  it("homologa a imagem de recuperação somente na integração e sem rede durante a execução", () => {
    const job = YAML.parse(qualityWorkflow).jobs["integration-recovery-image"];
    expect(job.if).toBe("github.ref == 'refs/heads/integration/master-30-frentes'");
    const command = job.steps[1].run;
    expect(command).toContain("docker build --target recovery");
    expect(command).toContain("--network none --read-only --cap-drop ALL");
    expect(command).toContain("mysqldump --version");
    expect(command).toContain("invalid-command");
  });

  it("mantém os nomes explícitos de constraints dentro do limite de 64 caracteres do MySQL", () => {
    const migrationDir = path.join(root, "drizzle");
    const offenders = fs
      .readdirSync(migrationDir)
      .filter(file => /^\d{4}_.+\.sql$/.test(file))
      .flatMap(file => {
        const sql = fs.readFileSync(path.join(migrationDir, file), "utf8");
        return Array.from(sql.matchAll(/CONSTRAINT\s+`([^`]+)`/g), match => ({
          file,
          name: match[1],
          length: match[1].length,
        })).filter(item => item.length > 64);
      });

    expect(offenders).toEqual([]);
  });

  it("executa migrações após o MySQL ficar saudável e antes de iniciar a aplicação", () => {
    expect(compose.services?.migrate?.build?.target).toBe("migration");
    expect(compose.services?.migrate?.depends_on?.mysql?.condition).toBe("service_healthy");
    expect(compose.services?.app?.depends_on?.migrate?.condition).toBe("service_completed_successfully");
  });

  it("mantém a porta interna fixa e publica somente APP_PORT externamente", () => {
    expect(compose.services?.app?.environment?.PORT).toBe(3000);
    expect(compose.services?.app?.ports).toEqual(["${APP_PORT:-3000}:3000"]);
  });

  it("monitora a aplicação pelo endpoint de liveness já existente", () => {
    const healthcheck = JSON.stringify(compose.services?.app?.healthcheck ?? {});
    expect(healthcheck).toContain("/health/live");
    const runtime = dockerfile.split("FROM node:24-bookworm-slim AS runtime")[1];
    expect(runtime).toContain("HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3");
    expect(runtime).toContain(JSON.stringify(compose.services.app.healthcheck.test.slice(1)));

  });

  it("valida configuração, imagens e subida real do Docker Compose na CI", () => {
    expect(qualityWorkflow).toContain("docker compose config");
    expect(qualityWorkflow).toContain("docker compose build app migrate");
    expect(qualityWorkflow).toContain("docker compose up -d");
    expect(qualityWorkflow).toContain("/health/live");
    expect(qualityWorkflow).toContain("docker compose down -v --remove-orphans");
  });
});
