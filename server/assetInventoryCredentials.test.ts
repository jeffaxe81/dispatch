import { describe, expect, it, vi } from "vitest";
import { assetInventoryBaseUrl, parseAssetInventoryCredentials } from "./assetInventoryCredentials";
import { createAssetInventoryClient } from "./assetInventoryClient";

const a = "A".repeat(43), b = "B".repeat(43);
const identity = { tenantId: "22", userId: "94", correlationId: "correlation-test-22" };
describe("Motor V1 machine credential boundary", () => {
  it("isolates server-side credentials and rejects duplicate, malformed or legacy fallback configurations", () => {
    const first = { tenantId: "22", token: a };
    const second = { tenantId: "23", token: b };
    expect(parseAssetInventoryCredentials(JSON.stringify([first,second])).get("23")).toBe(b);
    for (const config of ["", "null", "{}", JSON.stringify([]), JSON.stringify([first,first]),
      JSON.stringify([first,{...second,token:a}]),JSON.stringify([{...first,token:"invalid"}]),
      JSON.stringify([{...first,tenantId:"legacy"}]),JSON.stringify([{...first,extra:true}])]) {
      expect(() => parseAssetInventoryCredentials(config)).toThrow("Invalid ASSET_INVENTORY_CLIENTS_JSON configuration");
    }
  });
  it("accepts HTTPS or literal loopback only (no URL credentials or paths)", () => {
    expect(assetInventoryBaseUrl("https://motor.invalid/")).toBe("https://motor.invalid");
    expect(assetInventoryBaseUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    for (const url of ["http://motor.invalid", "ftp://127.0.0.1", "https://u:p@motor.invalid",
      "https://motor.invalid/path","https://motor.invalid/?secret","https://motor.invalid/#fragment"]) {
      expect(() => assetInventoryBaseUrl(url)).toThrow("Invalid ASSET_INVENTORY_BASE_URL configuration");
    }
  });
  it("selects by tenant, never uses a fallback, never forwards user or permission headers", async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      const headers = new Headers(init?.headers);
      const tenant = headers.get("x-inventory-expected-tenant");
      expect(headers.get("authorization")).toBe("Bearer " + (tenant==="22"?a:b));
      expect(headers.has("x-user-id")).toBe(false);
      expect(headers.has("x-permissions")).toBe(false);
      return new Response(JSON.stringify({ items: [], page: 1, pageSize: 25, total: 0, totalPages: 0 }));
    });
    const client = createAssetInventoryClient({baseUrl:"https://motor.invalid",credentials:new Map([["22",a],["23",b]]),fetcher});
    await client.search(identity);
    await client.search({...identity,tenantId:"23"});
    await expect(client.search({...identity,tenantId:"24"})).rejects.toMatchObject({code:"asset_inventory.unavailable",retryable:false});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([401,403])("sanitizes Motor authentication/permission error %s", async status => {
    const client = createAssetInventoryClient({baseUrl:"https://motor.invalid",credentials:new Map([["22",a]]),fetcher:async()=>new Response("secret remote detail",{status})});
    await expect(client.search(identity)).rejects.toMatchObject({code:"asset_inventory.unavailable",message:"Asset Inventory authorization unavailable",retryable:false,status});
  });
});
