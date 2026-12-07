import { describe, expect, it, vi } from "vitest";
import { OsrmRouteProvider, RouteProviderError } from "./routingProvider";

describe("OsrmRouteProvider", () => {
  it("normaliza rota OSRM em contrato GeoJSON independente do provedor", async () => {
    const fakeFetch = vi.fn(async () => new Response(JSON.stringify({
      code: "Ok",
      routes: [{
        distance: 1250,
        duration: 180,
        geometry: {
          type: "LineString",
          coordinates: [[-48.91, -27.1], [-48.92, -27.11]],
        },
      }],
    }), { status: 200 }));

    const provider = new OsrmRouteProvider("https://osrm.example", fakeFetch as typeof fetch, 1000);
    const result = await provider.calculateRoute({
      origin: { latitude: -27.1, longitude: -48.91 },
      destination: { latitude: -27.11, longitude: -48.92 },
    });

    expect(result.provider).toBe("osrm");
    expect(result.distanceMeters).toBe(1250);
    expect(result.durationSeconds).toBe(180);
    expect(result.geometry.type).toBe("LineString");
  });

  it("bloqueia coordenadas inválidas antes de chamar o provedor", async () => {
    const fakeFetch = vi.fn();
    const provider = new OsrmRouteProvider("https://osrm.example", fakeFetch as typeof fetch);

    await expect(provider.calculateRoute({
      origin: { latitude: -95, longitude: -48.91 },
      destination: { latitude: -27.11, longitude: -48.92 },
    })).rejects.toMatchObject<RouteProviderError>({ code: "INVALID_POINT" });

    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it("converte falha de rede em indisponibilidade controlada", async () => {
    const fakeFetch = vi.fn(async () => { throw new Error("offline"); });
    const provider = new OsrmRouteProvider("https://osrm.example", fakeFetch as typeof fetch);

    await expect(provider.calculateRoute({
      origin: { latitude: -27.1, longitude: -48.91 },
      destination: { latitude: -27.11, longitude: -48.92 },
    })).rejects.toMatchObject<RouteProviderError>({ code: "UNAVAILABLE" });
  });
  const routeRequest = {
    origin: { latitude: -27.1, longitude: -48.91 },
    destination: { latitude: -27.11, longitude: -48.92 },
  };
  const route = {
    distance: 100,
    duration: 20,
    geometry: { type: "LineString", coordinates: [[-48.91, -27.1], [-48.92, -27.11]] },
  };

  it("mantém o prazo enquanto aguarda o corpo da resposta", async () => {
    vi.useFakeTimers();
    try {
      const fakeFetch: typeof fetch = async (_url, init) => {
        const stream = new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () => {
              controller.error(new DOMException("Aborted", "AbortError"));
            }, { once: true });
          },
        });
        return new Response(stream);
      };
      const provider = new OsrmRouteProvider("https://osrm.example", fakeFetch, 50);
      const pending = provider.calculateRoute(routeRequest);
      const outcome = pending.catch(error => error);
      await vi.advanceTimersByTimeAsync(51);
      // Do not leave this test hanging on a regression in the timeout.
      await expect(Promise.race([outcome, Promise.resolve("body still pending")]))
        .resolves.toMatchObject({ code: "TIMEOUT" });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    "{not-json",
    "null",
    JSON.stringify({ code: "Ok", routes: { 0: route } }),
    JSON.stringify({ code: "Ok", routes: [{ ...route, distance: -1 }] }),
    JSON.stringify({ code: "Ok", routes: [{ ...route, duration: -1 }] }),
    JSON.stringify({ code: "Ok", routes: [{ ...route, geometry: { ...route.geometry, coordinates: [[181, 0], [0, 0]] } }] }),
    JSON.stringify({ code: "Ok", routes: [{ ...route, geometry: { ...route.geometry, coordinates: [[0, 91], [0, 0]] } }] }),
  ])("trata resposta inválida como erro controlado: %s", async body => {
    const provider = new OsrmRouteProvider("https://osrm.example", async () => new Response(body));
    await expect(provider.calculateRoute(routeRequest)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});
