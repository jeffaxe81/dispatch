// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentLocation } from "./useAgentLocation";

const mocks = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: { teams: { recordLocation: { useMutation: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }) } } },
}));

const callbacks: PositionCallback[] = [];
const errors: PositionErrorCallback[] = [];
const watchPosition = vi.fn((success: PositionCallback, error: PositionErrorCallback) => {
  callbacks.push(success);
  errors.push(error);
  return callbacks.length;
});
const clearWatch = vi.fn();
const original = Object.getOwnPropertyDescriptor(navigator, "geolocation");
const position = { timestamp: 1000, coords: { latitude: 1, longitude: 2, accuracy: 12, speed: null, heading: null } } as GeolocationPosition;

beforeEach(() => {
  callbacks.length = 0;
  errors.length = 0;
  vi.clearAllMocks();
  mocks.mutateAsync.mockResolvedValue({});
  Object.defineProperty(navigator, "geolocation", { configurable: true, value: { watchPosition, clearWatch } });
});
afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(navigator, "geolocation", original);
  else Reflect.deleteProperty(navigator, "geolocation");
});

describe("ciclo de geolocalização do agente web", () => {
  it("mantém um único watcher após atualização de estado e renderização", async () => {
    const { rerender, result } = renderHook(() => useAgentLocation(4, true));
    await act(async () => { callbacks[0](position); });
    rerender();
    expect(watchPosition).toHaveBeenCalledTimes(1);
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe("sharing");
  });

  it("ignora callback atrasado após desligar e não altera a equipe", async () => {
    const { rerender } = renderHook(({ enabled, team }) => useAgentLocation(team, enabled), { initialProps: { enabled: true, team: 4 } });
    rerender({ enabled: false, team: 4 });
    rerender({ enabled: true, team: 5 });
    await act(async () => { callbacks[0](position); });
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    await act(async () => { callbacks[1](position); });
    expect(mocks.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ teamId: 5 }));
    expect(clearWatch).toHaveBeenCalledWith(1);
  });

  it("ignora falha tardia e evita envio simultâneo após troca de equipe", async () => {
    let reject!: (reason: Error) => void;
    mocks.mutateAsync.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const { rerender, result } = renderHook(({ team }) => useAgentLocation(team, true), { initialProps: { team: 4 } });
    act(() => { callbacks[0](position); });
    rerender({ team: 5 });
    act(() => { callbacks[1](position); });
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("falha antiga")); });
    expect(result.current.state).toBe("requesting");
    await act(async () => { callbacks[1](position); });
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(2);
    expect(result.current.state).toBe("sharing");
  });

  it("não duplica envio na mesma janela de vinte segundos", async () => {
    renderHook(() => useAgentLocation(4, true));
    await act(async () => { callbacks[0](position); });
    await act(async () => { callbacks[0](position); });
    expect(mocks.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("explica permissão negada e ignora erros após desligar", () => {
    const { result, rerender } = renderHook(({ enabled }) => useAgentLocation(4, enabled), { initialProps: { enabled: true } });
    act(() => { errors[0]({ code: 1 } as GeolocationPositionError); });
    expect(result.current.message).toMatch(/Permissão de localização negada/);
    rerender({ enabled: false });
    act(() => { errors[0]({ code: 2 } as GeolocationPositionError); });
    expect(result.current.state).toBe("idle");
  });
});
