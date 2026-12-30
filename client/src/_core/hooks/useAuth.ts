import { trpc } from "@/lib/trpc";
import { TRPCClientError } from "@trpc/client";
import { clearBrowserDispatchDataOnLogout } from "@/lib/dispatchSensitiveStorage";
import { useCallback, useEffect, useMemo } from "react";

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

export function useAuth(options?: UseAuthOptions) {
  const { redirectOnUnauthenticated = false, redirectPath } = options ?? {};
  const utils = trpc.useUtils();

  const meQuery = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });

  const logoutMutation = trpc.auth.logout.useMutation({
    onSuccess: () => {
      utils.auth.me.setData(undefined, null);
    },
  });

  const logout = useCallback(async () => {
    try {
      await logoutMutation.mutateAsync();
    } catch (error: unknown) {
      if (
        error instanceof TRPCClientError &&
        error.data?.code === "UNAUTHORIZED"
      ) {
        return;
      }
      throw error;
    } finally {
      if (typeof window !== "undefined") clearBrowserDispatchDataOnLogout(window);
      utils.auth.me.setData(undefined, null);
      await utils.auth.me.invalidate();
    }
  }, [logoutMutation, utils]);

  const state = useMemo(() => {
    return {
      user: meQuery.data ?? null,
      loading: meQuery.isLoading || logoutMutation.isPending,
      error: meQuery.error ?? logoutMutation.error ?? null,
      isAuthenticated: Boolean(meQuery.data),
    };
  }, [
    meQuery.data,
    meQuery.error,
    meQuery.isLoading,
    logoutMutation.error,
    logoutMutation.isPending,
  ]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      try { window.localStorage.removeItem("axe-dispatch-local-user"); } catch {}
      try { window.sessionStorage.removeItem("axe-dispatch-local-user"); } catch {}
    }
  }, []);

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
