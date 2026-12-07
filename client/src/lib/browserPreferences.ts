export const ACTIVE_ORGANIZATION_STORAGE_KEY = "dispatch.activeOrganizationId";
export const SIDEBAR_WIDTH_KEY = "sidebar-width";
export const DEFAULT_WIDTH = 280;
export const MIN_WIDTH = 200;
export const MAX_WIDTH = 480;

export function readBrowserPreference(key: string): string | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeBrowserPreference(key: string, value: string): boolean {
  try {
    if (typeof window === "undefined") return false;
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function readActiveOrganizationPreference(): string | null {
  const value = readBrowserPreference(ACTIVE_ORGANIZATION_STORAGE_KEY);
  return value && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value))
    ? value
    : null;
}

export function persistActiveOrganizationPreference(id: number): boolean {
  return Number.isSafeInteger(id) && id > 0
    && writeBrowserPreference(ACTIVE_ORGANIZATION_STORAGE_KEY, String(id));
}

export function readDashboardSidebarWidth(): number {
  const value = readBrowserPreference(SIDEBAR_WIDTH_KEY);
  if (!value || !/^\d{1,3}$/.test(value)) return DEFAULT_WIDTH;
  const width = Number(value);
  return width >= MIN_WIDTH && width <= MAX_WIDTH ? width : DEFAULT_WIDTH;
}
