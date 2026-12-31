import { DURABLE_EPOCH_KEY, DURABLE_QUEUE_KEY } from "./durableTransitionQueue";

type LocalKeys = Pick<Storage, "length" | "key" | "removeItem">;

const SENSITIVE_EXACT_KEYS = new Set([
  "axe-dispatch-local-user",
  "dispatch.activeOrganizationId",
  DURABLE_QUEUE_KEY,
  DURABLE_EPOCH_KEY,
]);
const SENSITIVE_PREFIXES = [
  "dispatch.offline.",
  "dispatch.kanban.views.v1.",
] as const;

/**
 * F050: remove only application-owned sensitive keys, never clear() all
 * browser storage (which could delete unrelated apps and session settings).
 * Enumerate first, so removing a key does not shift indices being inspected.
 */
export function clearSensitiveDispatchStorage(storage: LocalKeys): string[] {
  const keys: string[] = [];
  try {
    const length = storage.length;
    for (let i = 0; i < length; i++) {
      let key: string | null;
      try { key = storage.key(i); } catch { continue; }
      if (key && (SENSITIVE_EXACT_KEYS.has(key) ||
        SENSITIVE_PREFIXES.some(prefix => key.startsWith(prefix)))) keys.push(key);
    }
  } catch { /* storage enumeration unavailable */ }
  const cleared: string[] = [];
  for (const key of keys) {
    try { storage.removeItem(key); cleared.push(key); } catch { /* retry on next logout */ }
  }
  return cleared;
}

export function clearDispatchDataOnLogout(local: LocalKeys, session: LocalKeys) {
  return {
    local: clearSensitiveDispatchStorage(local),
    session: clearSensitiveDispatchStorage(session),
  };
}

/** A blocked storage getter must not prevent clearing the other store or finishing logout. */
export function clearBrowserDispatchDataOnLogout(browser: Pick<Window, "localStorage" | "sessionStorage">) {
  const clear = (key: "localStorage" | "sessionStorage") => {
    try { return clearSensitiveDispatchStorage(browser[key]); }
    catch { return []; }
  };
  return { local: clear("localStorage"), session: clear("sessionStorage") };
}

const TENANT_SWITCH_EXACT_KEYS = new Set([
  "axe-dispatch-local-user",
  DURABLE_QUEUE_KEY,
  DURABLE_EPOCH_KEY,
]);

function clearTenantScopedStorage(storage: LocalKeys): string[] {
  const keys: string[] = [];
  try {
    const length = storage.length;
    for (let i = 0; i < length; i++) {
      let key: string | null;
      try { key = storage.key(i); } catch { continue; }
      if (key && (TENANT_SWITCH_EXACT_KEYS.has(key) ||
        SENSITIVE_PREFIXES.some(prefix => key.startsWith(prefix)))) keys.push(key);
    }
  } catch { /* storage enumeration unavailable */ }
  const cleared: string[] = [];
  for (const key of keys) {
    try { storage.removeItem(key); cleared.push(key); } catch { /* retry on next switch */ }
  }
  return cleared;
}

/** R020: Clear tenant-scoped client caches on organization switch without removing activeOrganizationId or theme. */
export function clearTenantScopedBrowserCaches(browser: Pick<Window, "localStorage" | "sessionStorage">) {
  const clear = (key: "localStorage" | "sessionStorage") => {
    try { return clearTenantScopedStorage(browser[key]); }
    catch { return []; }
  };
  return { local: clear("localStorage"), session: clear("sessionStorage") };
}
