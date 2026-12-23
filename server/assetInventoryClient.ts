import { assetInventoryBaseUrl } from "./assetInventoryCredentials.ts";

export interface AssetInventoryIdentity {
  tenantId: string;
  userId: string;
  correlationId: string;
}

export interface AssetInventorySummary {
  tenantId: string;
  id: string;
  code: string;
  name: string;
  assetType: string;
  status: string;
  [key: string]: unknown;
}

export interface AssetInventoryLocation {
  tenantId: string;
  assetId: string;
  latitude: number;
  longitude: number;
  source?: string;
  [key: string]: unknown;
}

export interface AssetInventorySearchResult {
  items: AssetInventorySummary[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface DispatchReferenceInput {
  referenceType: "occurrence" | "order" | "activity";
  referenceId: string;
  idempotencyKey: string;
}

export interface AssetInventoryClientError extends Error {
  code: string;
  retryable: boolean;
  status?: number;
}

export interface AssetInventoryClient {
  search(identity: AssetInventoryIdentity, query?: { query?: string; assetType?: string; status?: string; page?: number; pageSize?: number }): Promise<AssetInventorySearchResult>;
  getById(identity: AssetInventoryIdentity, assetId: string): Promise<AssetInventorySummary>;
  getLocation(identity: AssetInventoryIdentity, assetId: string): Promise<AssetInventoryLocation>;
  linkDispatchReference(identity: AssetInventoryIdentity, assetId: string, input: DispatchReferenceInput): Promise<Record<string, unknown>>;
}

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface CreateAssetInventoryClientOptions {
  baseUrl: string;
  credentials: ReadonlyMap<string, string>;
  timeoutMs?: number;
  fetcher?: Fetcher;
}

function clientError(code: string, message: string, retryable: boolean, status?: number): AssetInventoryClientError {
  const error = new Error(message) as AssetInventoryClientError;
  error.name = "AssetInventoryClientError";
  error.code = code;
  error.retryable = retryable;
  if (status !== undefined) error.status = status;
  return error;
}

function invalidResponse(): never {
  // Never include remote data, identifiers or parser errors in public errors.
  throw clientError("asset_inventory.invalid_response", "Asset Inventory returned an invalid response", false, 502);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalidResponse();
  return value as Record<string, unknown>;
}

function nonEmpty(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) invalidResponse();
  return value;
}

function integer(value: unknown, min: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) invalidResponse();
  return value;
}

function coordinate(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > max) invalidResponse();
  return value;
}

function assetSummary(value: unknown, tenantId: string, assetId?: string): AssetInventorySummary {
  const asset = record(value);
  if (asset.tenantId !== tenantId || (assetId !== undefined && asset.id !== assetId)) invalidResponse();
  // Only expose the Dispatch context; geography must come from the separately
  // validated location endpoint, never arbitrary fields on the asset document.
  return {
    tenantId, id: nonEmpty(asset.id), code: nonEmpty(asset.code),
    name: nonEmpty(asset.name), assetType: nonEmpty(asset.assetType), status: nonEmpty(asset.status),
  };
}

function searchResult(value: unknown, tenantId: string, query: { page?: number; pageSize?: number }): AssetInventorySearchResult {
  const result = record(value);
  if (!Array.isArray(result.items)) invalidResponse();
  const page = integer(result.page, 1);
  const pageSize = integer(result.pageSize, 1);
  const total = integer(result.total, 0);
  const totalPages = integer(result.totalPages, 0);
  if ((query.page !== undefined && query.page !== page) ||
      (query.pageSize !== undefined && query.pageSize !== pageSize) ||
      result.items.length > pageSize || totalPages !== Math.ceil(total / pageSize)) invalidResponse();
  // Reject the whole page if any item is outside the requested tenant.
  return { items: result.items.map(item => assetSummary(item, tenantId)), page, pageSize, total, totalPages };
}

function assetLocation(value: unknown, tenantId: string, assetId: string): AssetInventoryLocation {
  const location = record(value);
  if (location.tenantId !== tenantId || location.assetId !== assetId) invalidResponse();
  return {
    tenantId, assetId, latitude: coordinate(location.latitude, 90), longitude: coordinate(location.longitude, 180),
    ...(location.source === undefined ? {} : { source: nonEmpty(location.source) }),
  };
}

function dispatchReference(value: unknown, tenantId: string, assetId: string, input: DispatchReferenceInput): Record<string, unknown> {
  const reference = record(value);
  if (reference.tenantId !== tenantId || reference.assetId !== assetId ||
      reference.referenceType !== input.referenceType || reference.referenceId !== input.referenceId ||
      reference.idempotencyKey !== input.idempotencyKey || reference.source !== "dispatch") invalidResponse();
  return { id: nonEmpty(reference.id), tenantId, assetId,
    referenceType: input.referenceType, referenceId: input.referenceId,
    idempotencyKey: input.idempotencyKey, source: "dispatch" };
}

function headers(identity: AssetInventoryIdentity, token: string, hasBody: boolean): Headers {
  return new Headers({
    accept: "application/json",
    ...(hasBody ? { "content-type": "application/json" } : {}),
    authorization: "Bearer " + token,
    "x-inventory-expected-tenant": identity.tenantId,
    "x-correlation-id": identity.correlationId,
  });
}

function assetPathSegment(assetId: string): string {
  // encodeURIComponent preserves "." and "..", which URL parsers normalize
  // as directory traversal rather than opaque asset identifiers.
  if (assetId === "." || assetId === "..") {
    throw clientError("asset_inventory.request_failed", "Asset Inventory asset identifier invalid", false, 400);
  }
  return encodeURIComponent(assetId);
}

export function createAssetInventoryClient(options: CreateAssetInventoryClientOptions): AssetInventoryClient {
  const baseUrl = assetInventoryBaseUrl(options.baseUrl);
  const credentials = new Map(options.credentials);
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? 3000;

  async function request(identity: AssetInventoryIdentity, path: string, init: RequestInit = {}): Promise<unknown> {
    const token = credentials.get(identity.tenantId);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw clientError("asset_inventory.unavailable", "Asset Inventory credential unavailable", false);
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(clientError("asset_inventory.unavailable", "Asset Inventory request timed out", true));
        controller.abort();
      }, timeoutMs);
    });
    try {
      // The identity headers and link payload must never follow an HTTP
      // redirect, even when the upstream returns a successful redirected body.
      return await Promise.race([
        (async () => {
          const response = await fetcher(`${baseUrl}${path}`, {
            ...init, headers: headers(identity, token, init.body !== undefined), signal: controller.signal, redirect: "manual",
          });
          if (response.redirected || (response.status >= 300 && response.status < 400)) {
            throw clientError("asset_inventory.request_failed", "Asset Inventory redirect rejected", false, response.status);
          }
          if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
              throw clientError("asset_inventory.unavailable", "Asset Inventory authorization unavailable", false, response.status);
            }
            if (response.status >= 500) throw clientError("asset_inventory.unavailable", "Asset Inventory service unavailable", true, response.status);
            throw clientError("asset_inventory.request_failed", "Asset Inventory request failed", false, response.status);
          }
          // Keep the same deadline through JSON consumption, not just headers.
          try {
            return await response.json() as unknown;
          } catch (error) {
            if (error instanceof SyntaxError) invalidResponse();
            throw error;
          }
        })(),
        deadline,
      ]);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error) throw error;
      throw clientError("asset_inventory.unavailable", "Asset Inventory service unavailable", true);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    }
  }

  return {
    async search(identity, query = {}) {
      const params = new URLSearchParams();
      if (query.query) params.set("query", query.query);
      if (query.assetType) params.set("assetType", query.assetType);
      if (query.status) params.set("status", query.status);
      if (query.page) params.set("page", String(query.page));
      if (query.pageSize) params.set("pageSize", String(query.pageSize));
      const suffix = params.size ? `?${params.toString()}` : "";
      return searchResult(await request(identity, `/api/v1/assets${suffix}`), identity.tenantId, query);
    },
    async getById(identity, assetId) {
      return assetSummary(await request(identity, `/api/v1/assets/${assetPathSegment(assetId)}`), identity.tenantId, assetId);
    },
    async getLocation(identity, assetId) {
      return assetLocation(await request(identity, `/api/v1/assets/${assetPathSegment(assetId)}/location`), identity.tenantId, assetId);
    },
    async linkDispatchReference(identity, assetId, input) {
      const result = await request(identity, `/api/v1/assets/${assetPathSegment(assetId)}/dispatch-references`, {
        method: "POST",
        body: JSON.stringify({ ...input, source: "dispatch" }),
      });
      return dispatchReference(result, identity.tenantId, assetId, input);
    },
  };
}
