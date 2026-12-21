import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateInventoryHomologationConfig } from "./inventory-external-preflight.mjs";

function normalizeBaseUrl(value) {
  return String(value || "").replace(/\/+$/, "");
}

function newCorrelationId() {
  return `inventory-hml-${randomUUID()}`;
}

async function requestJson({ baseUrl, pathname, method = "GET", tenantId, userId, correlationId, timeoutMs, authToken, body }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${normalizeBaseUrl(baseUrl)}${pathname}`, {
      method,
      redirect: "manual", // Não seguir 3xx para hosts fora da allowlist.
      signal: controller.signal,
      headers: {
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
        "x-tenant-id": tenantId,
        "x-user-id": userId,
        "x-correlation-id": correlationId,
        ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    return { ok: response.ok, status: response.status, payload };
  } catch {
    return {
      ok: false,
      status: 0,
      payload: null,
      networkError: "request_failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

function pushCheck(checks, name, passed, details = {}) {
  checks.push({ name, status: passed ? "PASS" : "FAIL", ...details });
}

/**
 * Isolamento estrito da suíte Vitest: somente um servidor HTTP de loopback
 * em NODE_ENV=test. Nenhum destino remoto escapa do preflight.
 */
function isLocalTestFixture(options) {
  if (process.env.NODE_ENV !== "test") return false;
  try {
    return [options.assetMotorBaseUrl, options.dispatchBaseUrl].every(value => {
      const url = new URL(value);
      return url.protocol === "http:" && url.hostname === "127.0.0.1" &&
        !!url.port && url.pathname === "/" && !url.search && !url.hash &&
        !url.username && !url.password;
    });
  } catch {
    return false;
  }
}

function nonEmpty(value, max = 300) {
  return typeof value === "string" && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}
function validAssetId(id) {
  return nonEmpty(id, 128) && id !== "." && id !== "..";
}
function assetSummary(asset, tenantId, assetId) {
  return asset && typeof asset === "object" && !Array.isArray(asset) &&
    asset.tenantId === tenantId && validAssetId(asset.id) &&
    (assetId === undefined || asset.id === assetId) &&
    nonEmpty(asset.code) && nonEmpty(asset.name) &&
    nonEmpty(asset.assetType) && nonEmpty(asset.status);
}
function validPage(payload, tenantId) {
  return payload && Array.isArray(payload.items) && payload.items.length > 0 &&
    payload.page === 1 && payload.pageSize === 10 &&
    Number.isSafeInteger(payload.total) && payload.total >= payload.items.length &&
    payload.totalPages === Math.ceil(payload.total / payload.pageSize) &&
    payload.items.length <= payload.pageSize &&
    payload.items.every(item => assetSummary(item, tenantId));
}
function validReference(payload, tenantId, assetId, input) {
  return payload && nonEmpty(payload.id, 128) && payload.tenantId === tenantId &&
    payload.assetId === assetId && payload.referenceType === input.referenceType &&
    payload.referenceId === input.referenceId && payload.source === input.source &&
    payload.idempotencyKey === input.idempotencyKey;
}
function motorDenial(response, correlationId) {
  const payload = response.payload;
  const code = response.status === 403 ? "authorization.forbidden"
    : response.status === 404 ? "asset.not_found" : undefined;
  // 401 alone only establishes missing/invalid authentication, not tenant denial.
  // Accept the Motor's own correlated, fail-closed error envelope, not a proxy
  // 404, redirect, or an error body carrying extra asset metadata.
  return Boolean(code && payload && Object.keys(payload).length === 3 &&
    payload.envelopeVersion === "1" && payload.correlationId === correlationId &&
    payload.error && Object.keys(payload.error).length === 3 &&
    payload.error.code === code && payload.error.message === (response.status === 403 ? "Operation not permitted" : "Asset not found") &&
    payload.error.retryable === false);
}

export async function runInventoryExternalHomologation(options) {
  const {
    assetMotorBaseUrl,
    dispatchBaseUrl,
    tenantA,
    tenantB,
    userId,
    incidentReference,
    timeoutMs = 3000,
    authToken,
  } = options;

  if (!isLocalTestFixture(options)) validateInventoryHomologationConfig(options);
  if (!nonEmpty(tenantA, 128) || !nonEmpty(tenantB, 128) || tenantA === tenantB ||
      !nonEmpty(userId, 128) || !nonEmpty(incidentReference, 100)) {
    throw new Error("INVENTORY_PREFLIGHT_IDENTITY_INVALID");
  }
  const checks = [];
  const correlationIds = [];
  let assetId;
  const correlation = () => {
    const id = newCorrelationId();
    correlationIds.push(id);
    return id;
  };
  const report = () => ({
    status: checks.every(check => check.status === "PASS") ? "PASS" : "FAIL",
    generatedAt: new Date().toISOString(),
    ...(assetId ? { assetId, incidentReference } : {}),
    checks,
    correlationIds: [...new Set(correlationIds)],
  });
  const motor = (pathname, extra = {}) => requestJson({
    baseUrl: assetMotorBaseUrl, pathname, tenantId: tenantA, userId,
    correlationId: correlation(), timeoutMs, authToken, ...extra,
  });

  const search = await motor("/api/v1/assets?query=PST&page=1&pageSize=10");
  const searchValid = search.ok && validPage(search.payload, tenantA);
  pushCheck(checks, "asset-search", searchValid, { httpStatus: search.status });
  if (!searchValid) {
    if (search.status === 0) pushCheck(checks, "motor-unavailable", true, { error: "request_failed" });
    return report();
  }

  assetId = search.payload.items[0].id;
  const assetPath = `/api/v1/assets/${encodeURIComponent(assetId)}`;
  const detail = await motor(assetPath);
  const version = detail.payload?.version;
  const detailValid = detail.ok && assetSummary(detail.payload, tenantA, assetId) &&
    Number.isSafeInteger(version) && version > 0 && version <= 2147483647;
  pushCheck(checks, "asset-detail", detailValid, { httpStatus: detail.status });
  if (!detailValid) return report();

  const location = await motor(assetPath + "/location");
  const point = location.payload;
  const locationValid = location.ok && point?.tenantId === tenantA && point?.assetId === assetId &&
    Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180;
  pushCheck(checks, "asset-location", locationValid, { httpStatus: location.status });
  if (!locationValid) return report();

  // All read identity and negative isolation gates must pass BEFORE any write.
  const crossCorrelation = correlation();
  const crossTenant = await requestJson({
    baseUrl: assetMotorBaseUrl, pathname: assetPath, tenantId: tenantB, userId,
    correlationId: crossCorrelation, timeoutMs, authToken,
  });
  const denied = motorDenial(crossTenant, crossCorrelation);
  pushCheck(checks, "tenant-isolation", denied, { httpStatus: crossTenant.status });
  if (!denied) return report();

  const reference = {
    referenceType: "occurrence",
    referenceId: incidentReference,
    source: "dispatch",
    idempotencyKey: `${tenantA}:occurrence:${incidentReference}`,
  };
  const referencePath = assetPath + "/dispatch-references";
  const link = await motor(referencePath, { method: "POST", body: reference });
  const linked = link.ok && validReference(link.payload, tenantA, assetId, reference);
  pushCheck(checks, "dispatch-reference-link", linked, { httpStatus: link.status });
  if (!linked) return report();

  // Deliberate, explicit replay only after a validated acknowledgement.
  // Never repeat a failed or ambiguous POST.
  const linkReplay = await motor(referencePath, { method: "POST", body: reference });
  const sameReference = linkReplay.ok && validReference(linkReplay.payload, tenantA, assetId, reference) &&
    linkReplay.payload.id === link.payload.id;
  pushCheck(checks, "dispatch-reference-replay", sameReference, { httpStatus: linkReplay.status });
  if (!sameReference) return report();

  const listed = await motor(referencePath);
  const references = listed.payload;
  const readback = listed.ok && Array.isArray(references) &&
    references.every(item => item && item.tenantId === tenantA && item.assetId === assetId) &&
    references.filter(item => item.idempotencyKey === reference.idempotencyKey).length === 1 &&
    references.some(item => validReference(item, tenantA, assetId, reference) && item.id === link.payload.id);
  pushCheck(checks, "dispatch-reference-readback", readback, { httpStatus: listed.status });
  if (!readback) return report();

  // Fixed length avoids exceeding the M15 eventId limit for long tenant/asset IDs.
  const eventId = `homologation:${randomUUID()}`;
  const baseEvent = {
    eventId,
    eventType: "asset.updated",
    eventVersion: "1",
    tenantId: tenantA,
    assetId,
    assetVersion: version,
    correlationId: correlation(),
    occurredAt: new Date().toISOString(),
    payload: { code: detail.payload.code, status: detail.payload.status },
  };

  const deliver = (body, correlationId) => requestJson({
    baseUrl: dispatchBaseUrl, pathname: "/homologation/events", method: "POST",
    tenantId: tenantA, userId, correlationId, timeoutMs, authToken, body,
  });
  const eventProcessed = await deliver(baseEvent, baseEvent.correlationId);
  const primaryEventStatus = eventProcessed.payload?.status;
  const staleVersion = primaryEventStatus === "ignored" && eventProcessed.payload?.reason === "stale_version";
  const processed = eventProcessed.ok && eventProcessed.payload?.eventId === eventId &&
    (primaryEventStatus === "processed" || staleVersion);
  pushCheck(checks, "event-processed", processed, {
    httpStatus: eventProcessed.status,
    eventStatus: ["processed", "ignored", "duplicate"].includes(primaryEventStatus) ? primaryEventStatus : null,
    ...(staleVersion ? { reason: "stale_version" } : {}),
  });
  if (!processed) return report();

  const eventReplay = await deliver(baseEvent, baseEvent.correlationId);
  const duplicated = eventReplay.ok && eventReplay.payload?.status === "duplicate" &&
    eventReplay.payload?.eventId === eventId;
  pushCheck(checks, "event-replay-idempotent", duplicated, { httpStatus: eventReplay.status });
  if (!duplicated) return report();

  const incompatibleCorrelation = correlation();
  const incompatible = await deliver({
    ...baseEvent, eventId: `${eventId}:v999`, eventVersion: "999", correlationId: incompatibleCorrelation,
  }, incompatibleCorrelation);
  pushCheck(checks, "event-unsupported-version-fail-closed",
    incompatible.status === 422 && incompatible.payload?.code === "asset_event.unsupported_version",
    { httpStatus: incompatible.status });
  return report();
}

export function formatMarkdownReport(report) {
  const lines = [
    "# Homologação Externa — Inventário ↔ Despacho",
    "",
    `- Status: **${report.status}**`,
    `- Gerado em: ${report.generatedAt}`,
    ...(report.assetId ? [`- Ativo: ${report.assetId}`] : []),
    ...(report.incidentReference ? [`- Ocorrência: ${report.incidentReference}`] : []),
    "",
    "## Checks",
    "",
    ...report.checks.map(check => `- ${check.status === "PASS" ? "✅" : "❌"} ${check.name}${check.httpStatus !== undefined ? ` (HTTP ${check.httpStatus})` : ""}`),
    "",
    "## Correlation IDs",
    "",
    ...(report.correlationIds.length ? report.correlationIds.map(id => `- \`${id}\``) : ["- Nenhum correlation ID coletado."]),
  ];
  return `${lines.join("\n")}\n`;
}

function readCliOptions(env) {
  const required = ["ASSET_MOTOR_BASE_URL", "DISPATCH_BASE_URL", "TENANT_A", "TENANT_B", "HOMOLOGATION_USER_ID", "HOMOLOGATION_INCIDENT_REFERENCE"];
  const missing = required.filter(name => !env[name]);
  if (missing.length) throw new Error(`Variáveis obrigatórias ausentes: ${missing.join(", ")}`);

  return {
    assetMotorBaseUrl: env.ASSET_MOTOR_BASE_URL,
    dispatchBaseUrl: env.DISPATCH_BASE_URL,
    tenantA: env.TENANT_A,
    tenantB: env.TENANT_B,
    userId: env.HOMOLOGATION_USER_ID,
    incidentReference: env.HOMOLOGATION_INCIDENT_REFERENCE,
    timeoutMs: Number(env.HOMOLOGATION_TIMEOUT_MS || 3000),
    authToken: env.HOMOLOGATION_AUTH_TOKEN || undefined,
    allowedHosts: env.HOMOLOGATION_ALLOWED_HOSTS,
    executionApproval: env.HOMOLOGATION_EXECUTION_APPROVAL,
  };
}

async function runCli() {
  const report = await runInventoryExternalHomologation(readCliOptions(process.env));
  const outputDir = process.env.HOMOLOGATION_REPORT_DIR || "artifacts/homologation";
  await mkdir(outputDir, { recursive: true });
  await writeFile(path.join(outputDir, "inventory-external-homologation.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(path.join(outputDir, "inventory-external-homologation.md"), formatMarkdownReport(report), "utf8");
  process.stdout.write(formatMarkdownReport(report));
  if (report.status !== "PASS") process.exitCode = 1;
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  runCli().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

