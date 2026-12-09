import { accessSync, constants } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const HOST = "127.0.0.1";
const PORT = 4173;
const PAGE_URL = `http://${HOST}:${PORT}/`;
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
    const paths = candidate.includes("/")
      ? [resolve(candidate)]
      : (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(directory => join(directory, candidate));

    for (const executable of paths) {
      try {
        accessSync(executable, constants.X_OK);
        return executable;
      } catch {
        // Try the next browser executable.
      }
    }
  }

  throw new Error("Chrome/Chromium não encontrado no executor.");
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

async function capture(browser, name, width, height) {
  const page = await browser.newPage({ viewport: { width, height } });
  const screenshot = resolve(outputDir, `${name}.png`);

  try {
    const response = await page.goto(PAGE_URL, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    if (!response?.ok()) throw new Error(`${name}: HTTP ${response?.status() ?? "indisponível"}`);

    await page.locator('body[data-gis-overflow][data-gis-leaflet="ready"]')
      .waitFor({ state: "attached", timeout: 15000 });
    const dom = await page.content();
    assertDom(dom, name);
    await page.screenshot({ path: screenshot, timeout: 15000 });
    await writeFile(resolve(outputDir, `${name}.dom.html`), dom, "utf8");

    return { name, width, height };
  } finally {
    await page.close();
  }
}

const executablePath = findChrome();
await mkdir(outputDir, { recursive: true });
const reportPath = resolve(outputDir, "report.json");
await rm(reportPath, { force: true });

const server = await createServer({
  configFile: resolve("vite.gis-visual.config.ts"),
  server: { host: HOST, port: PORT, strictPort: true },
});

let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath, timeout: 15000 });
  const results = [
    await capture(browser, "desktop-1440x900", 1440, 900),
    await capture(browser, "mobile-390x844", 390, 844),
  ];

  const report = {
    status: "approved",
    generatedAt: new Date().toISOString(),
    provider: "OpenStreetMap / Leaflet",
    routeGeometry: "GeoJSON LineString",
    overflow: "ok",
    leaflet: "ready",
    captures: results,
  };
  await writeFile(
    reportPath,
    JSON.stringify(report, null, 2) + "\n",
    "utf8",
  );
  console.log(
    "gis_visual_homologation=approved desktop=1440x900 mobile=390x844 overflow=ok leaflet=ready",
  );
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
