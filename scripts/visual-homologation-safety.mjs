import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Resolve only actual executable files. Never pass CHROME_BIN to a shell.
export function findChrome(env = process.env) {
  const candidates = [
    env.CHROME_BIN,
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ].filter(Boolean);
  for (const candidate of candidates) {
    const paths = isAbsolute(candidate) || candidate.includes("/") || candidate.includes("\\")
      ? [resolve(candidate)]
      : (env.PATH ?? "").split(delimiter).filter(Boolean).map(dir => resolve(dir, candidate));
    for (const path of paths) {
      try {
        if (!statSync(path).isFile()) continue;
        accessSync(path, constants.X_OK);
        return path;
      } catch {
        // Continue checking known candidates.
      }
    }
  }
  throw new Error("Chrome/Chromium não encontrado no executor.");
}

// Credentials are consumed only by the parent script's controlled login.
export function visualChildEnv(env = process.env) {
  const { NEO_AUTH_USERNAME: _username, NEO_AUTH_PASSWORD: _password, ...rest } = env;
  return rest;
}

function localEndpoint(value, protocol) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Endpoint visual local inválido.");
  }
  if (url.protocol !== protocol || url.hostname !== "127.0.0.1" || !url.port ||
      url.username || url.password || url.hash) {
    throw new Error("Endpoint visual local inválido.");
  }
  return url;
}

export async function fetchVisualLoopback(value, options = {}, timeoutMs = 2000) {
  const url = localEndpoint(value, "http:");
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
}

export async function waitForVisualReady(value, label, timeoutMs = 20_000) {
  localEndpoint(value, "http:");
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    try {
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      const response = await fetchVisualLoopback(value, {}, Math.min(2000, remaining));
      const ready = response.ok;
      await response.body?.cancel();
      if (ready) return;
    } catch {
      // Only report the fixed diagnostic label, never the full request/error.
    }
    await delay(Math.min(150, Math.max(0, deadline - performance.now())));
  }
  throw new Error(`${label} não iniciou.`);
}

export function validateDevToolsWebSocket(value, expectedPort) {
  const url = localEndpoint(value, "ws:");
  if (!Number.isInteger(expectedPort) || expectedPort < 1 || expectedPort > 65535 ||
      url.port !== String(expectedPort) || url.search ||
      !/^\/devtools\/page\/[A-Za-z0-9_-]+$/.test(url.pathname)) {
    throw new Error("Endpoint DevTools local inválido.");
  }
  return url.href;
}
