export interface AssetInventoryIdentity {
  tenantId: string;
  userId: string;
  correlationId: string;
}

export interface AssetInventorySummary {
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

function headers(identity: AssetInventoryIdentity): Headers {
  return new Headers({
    accept: "application/json",
    "content-type": "application/json",
    "x-tenant-id": identity.tenantId,
    "x-user-id": identity.userId,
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
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? 3000;

  async function request<T>(identity: AssetInventoryIdentity, path: string, init: RequestInit = {}): Promise<T> {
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
            ...init, headers: headers(identity), signal: controller.signal, redirect: "manual",
          });
          if (response.redirected || (response.status >= 300 && response.status < 400)) {
            throw clientError("asset_inventory.request_failed", "Asset Inventory redirect rejected", false, response.status);
          }
          if (!response.ok) {
            if (response.status >= 500) throw clientError("asset_inventory.unavailable", "Asset Inventory service unavailable", true, response.status);
            throw clientError("asset_inventory.request_failed", "Asset Inventory request failed", false, response.status);
          }
          // Keep the same deadline through JSON consumption, not just headers.
          return await response.json() as T;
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
      return request<AssetInventorySearchResult>(identity, `/api/v1/assets${suffix}`);
    },
    async getById(identity, assetId) {
      return request<AssetInventorySummary>(identity, `/api/v1/assets/${assetPathSegment(assetId)}`);
    },
    async getLocation(identity, assetId) {
      return request<AssetInventoryLocation>(identity, `/api/v1/assets/${assetPathSegment(assetId)}/location`);
    },
    async linkDispatchReference(identity, assetId, input) {
      return request<Record<string, unknown>>(identity, `/api/v1/assets/${assetPathSegment(assetId)}/dispatch-references`, {
        method: "POST",
        body: JSON.stringify({ ...input, source: "dispatch" }),
      });
    },
  };
}
