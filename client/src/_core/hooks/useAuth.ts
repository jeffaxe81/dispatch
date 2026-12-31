import { trpc } from "@/lib/trpc";
import { TRPCClientError } from "@trpc/client";
import { clearBrowserDispatchDataOnLogout } from "@/lib/dispatchSensitiveStorage";
import { useCallback, useEffect, useMemo, useState } from "react";

export const AUTH_SESSION_REVOCATION_STORAGE_KEY = "dispatch.auth.revokedAt";

type UseAuthOptions = {
  redirectOnUnauthenticated?: boolean;
  redirectPath?: string;
};

/**
 * Only same-origin, absolute paths are accepted for post-logout redirects.
 * Anything else (scheme, protocol-relative "//host", backslashes or control
 * characters) falls back to /login, preventing an open redirect.
 */
export function safeRedirectPath(path: string | undefined): string {
  if (typeof path !== "string" || path.length === 0 || path.length > 2048) return "/login";
  if (!path.startsWith("/") || path.startsWith("//")) return "/login";
  if (path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path)) return "/login";
  return path;
}

/** R027: Notify other open browser tabs immediately when logout or revocation occurs. */
export function broadcastSessionRevocation(browser: Pick<Window, "localStorage">, timestamp = Date.now()): void {
  try {
    browser.localStorage.setItem(AUTH_SESSION_REVOCATION_STORAGE_KEY, String(timestamp));
  } catch { /* storage unavailable */ }
}

export function useAuth(options?: UseAuthOptions) {
  const { redirectOnUnauthenticated = false, redirectPath } = options ?? {};
  const utils = trpc.useUtils();
  const [logoutRemoteFailed, setLogoutRemoteFailed] = useState(false);

  const meQuery = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });

  const logoutMutation = trpc.auth.logout.useMutation({
    onSuccess: () => {
      setLogoutRemoteFailed(false);
      utils.auth.me.setData(undefined, null);
    },
  });

  const logout = useCallback(async () => {
    try {
      await logoutMutation.mutateAsync();
      setLogoutRemoteFailed(false);
    } catch (error: unknown) {
      if (
        error instanceof TRPCClientError &&
        error.data?.code === "UNAUTHORIZED"
      ) {
        setLogoutRemoteFailed(false);
        return;
      }
      // R026: Fail closed on the UI when remote revocation is not confirmed.
      setLogoutRemoteFailed(true);
      throw error;
    } finally {
      if (typeof window !== "undefined") {
        clearBrowserDispatchDataOnLogout(window);
        broadcastSessionRevocation(window);
      }
      utils.auth.me.setData(undefined, null);
      await utils.auth.me.invalidate();
    }
  }, [logoutMutation, utils]);

  const state = useMemo(() => {
    const user = logoutRemoteFailed ? null : (meQuery.data ?? null);
    return {
      user,
      loading: meQuery.isLoading || logoutMutation.isPending,
      error: meQuery.error ?? logoutMutation.error ?? null,
      isAuthenticated: Boolean(user),
      logoutRemoteFailed,
    };
  }, [
    meQuery.data,
    meQuery.error,
    meQuery.isLoading,
    logoutMutation.error,
    logoutMutation.isPending,
    logoutRemoteFailed,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try { window.localStorage.removeItem("axe-dispatch-local-user"); } catch {}
    try { window.sessionStorage.removeItem("axe-dispatch-local-user"); } catch {}

    // R027: Revoke local session state immediately when another tab logs out or clears storage.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== AUTH_SESSION_REVOCATION_STORAGE_KEY) return;
      clearBrowserDispatchDataOnLogout(window);
      utils.auth.me.setData(undefined, null);
      void utils.auth.me.invalidate();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [utils]);

  useEffect(() => {
    if (!redirectOnUnauthenticated) return;
    if (meQuery.isLoading || logoutMutation.isPending) return;
    if (state.user) return;
    if (typeof window === "undefined") return;
    if (redirectPath && window.location.pathname === redirectPath) return;

    window.location.assign(safeRedirectPath(redirectPath));
  }, [
    redirectOnUnauthenticated,
    redirectPath,
    logoutMutation.isPending,
    meQuery.isLoading,
    state.user,
  ]);

  return {
    ...state,
    refresh: () => meQuery.refetch(),
    logout,
  };
}
