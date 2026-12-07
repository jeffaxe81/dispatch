import { spawn, spawnSync } from "node:child_process";
import { mkdir, writeFile, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

const HOST = "127.0.0.1";
const PORT = 4173;
const URL = `http://${HOST}:${PORT}/`;
const outputDir = resolve("artifacts/gis-homologation");

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ].filter(Boolean);

  for (const candidate of candidates) {
    const check = spawnSync("bash", ["-c", 'command -v -- "$1"', "axe-gis-chrome", candidate], {
      encoding: "utf8",
    });
    if (check.status === 0) return check.stdout.trim();
  }

  throw new Error("Chrome/Chromium não encontrado no executor.");
}

async function waitForServer(server, getSpawnError) {
  let lastError;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (getSpawnError()) throw getSpawnError();
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error("Servidor visual encerrou antes da homologação");
    }
    try {
      const response = await fetch(URL, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250));
  }
  throw new Error(`Servidor visual não iniciou: ${String(lastError)}`);
}

function chromeArgs(width, height) {
  return [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    `--window-size=${width},${height}`,
    "--virtual-time-budget=6000",
    URL,
  ];
}

function runChrome(chrome, args) {
  const result = spawnSync(chrome, args, {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `Chrome falhou (${result.status ?? result.error?.code ?? "sem status"}): ${result.stderr || result.stdout || result.error?.message || ""}`,
    );
  }
  return result.stdout;
}

function assertDom(dom, label) {
  const required = [
    'data-gis-overflow="ok"',
    'data-gis-leaflet="ready"',
    "GIS-1 — Homologação visual",
    "OpenStreetMap / Leaflet",
    "Mapa operacional",
    "3 ocorrência(s) · 2 equipe(s) posicionada(s)",
    "OpenStreetMap contributors",
  ];
  const missing = required.filter(token => !dom.includes(token));
  if (missing.length > 0) {
    throw new Error(
      `${label}: evidência DOM incompleta: ${missing.join(", ")}`,
    );
  }
}

async function capture(chrome, name, width, height) {
  const screenshot = resolve(outputDir, `${name}.png`);
  await rm(screenshot, { force: true });
  runChrome(chrome, [
    ...chromeArgs(width, height).slice(0, -1),
    `--screenshot=${screenshot}`,
    URL,
  ]);

  const screenshotInfo = await stat(screenshot);
  if (!screenshotInfo.isFile() || screenshotInfo.size === 0) {
    throw new Error(`${name}: captura de tela ausente ou vazia`);
  }

  const dom = runChrome(chrome, [
    ...chromeArgs(width, height).slice(0, -1),
    "--dump-dom",
    URL,
  ]);
  assertDom(dom, name);
  await writeFile(resolve(outputDir, `${name}.dom.html`), dom, "utf8");

  return { name, width, height, screenshot };
}

await mkdir(outputDir, { recursive: true });
// Never retain approval evidence from an earlier execution.
await rm(resolve(outputDir, "report.json"), { force: true });
await Promise.all(["desktop-1440x900", "mobile-390x844"].flatMap(name =>
  [".png", ".dom.html"].map(ext => rm(resolve(outputDir, name + ext), { force: true }))
));

const server = spawn(
  "corepack",
  [
    "pnpm",
    "exec",
    "vite",
    "--config",
    "vite.gis-visual.config.ts",
    "--host",
    HOST,
    "--port",
    String(PORT),
    "--strictPort",
  ],
  {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "development" },
  },
);

let spawnError;
server.on("error", error => { spawnError = error; });
let serverOutput = "";
const appendOutput = chunk => {
  serverOutput = (serverOutput + chunk.toString()).slice(-65_536);
};
server.stdout.on("data", appendOutput);
server.stderr.on("data", appendOutput);

try {
  await waitForServer(server, () => spawnError);
  const chrome = findChrome();
  const results = [
    await capture(chrome, "desktop-1440x900", 1440, 900),
    await capture(chrome, "mobile-390x844", 390, 844),
  ];

  const report = {
    status: "approved",
    generatedAt: new Date().toISOString(),
    provider: "OpenStreetMap / Leaflet",
    routeGeometry: "GeoJSON LineString",
    overflow: "ok",
    leaflet: "ready",
    captures: results.map(({ name, width, height }) => ({
      name,
      width,
      height,
    })),
  };
  await writeFile(
    resolve(outputDir, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
    "utf8",
  );
  console.log(
    "gis_visual_homologation=approved desktop=1440x900 mobile=390x844 overflow=ok leaflet=ready",
  );
} catch (error) {
  console.error(serverOutput);
  throw error;
} finally {
  server.kill("SIGTERM");
}
