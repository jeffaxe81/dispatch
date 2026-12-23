import { trpc } from "@/lib/trpc";
import { TenantBoundaryShell } from "@/components/TenantBoundaryShell";
import { UNAUTHED_ERR_MSG } from '@shared/const';
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, httpLink, splitLink, TRPCClientError } from "@trpc/client";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import "./index.css";

const queryClient = new QueryClient();
export const ACTIVE_ORGANIZATION_STORAGE_KEY = "dispatch.activeOrganizationId";

const redirectToLoginIfUnauthorized = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;

  const isUnauthorized = error.message === UNAUTHED_ERR_MSG;

  if (!isUnauthorized) return;

  if (window.location.pathname !== "/login") window.location.href = "/login";
};

queryClient.getQueryCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.query.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Query Error]", error);
  }
});

queryClient.getMutationCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.mutation.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Mutation Error]", error);
  }
});

const trpcClient = trpc.createClient({
  links: [
    splitLink({
      // Isolate GPS admission failures from unrelated incident mutations.
      condition: op => op.path === "teams.recordLocation",
      true: httpLink({
        url: "/api/trpc",
        transformer: superjson,
        headers() {
          if (typeof window === "undefined") return {};
          const activeOrganizationId = window.localStorage.getItem(ACTIVE_ORGANIZATION_STORAGE_KEY);
          return activeOrganizationId ? { "x-organization-id": activeOrganizationId } : {};
        },
        fetch(input, init) {
          return globalThis.fetch(input, {...(init ?? {}), credentials: "include"});
        },
      }),
      false: httpBatchLink({
        url: "/api/trpc",
        transformer: superjson,
        headers() {
          if (typeof window === "undefined") return {};
          const activeOrganizationId = window.localStorage.getItem(ACTIVE_ORGANIZATION_STORAGE_KEY);
          return activeOrganizationId ? { "x-organization-id": activeOrganizationId } : {};
        },
        fetch(input, init) {
          return globalThis.fetch(input, {...(init ?? {}), credentials: "include"});
        },
      }),
    }),
  ],
});

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <TenantBoundaryShell>
        <App />
      </TenantBoundaryShell>
    </QueryClientProvider>
  </trpc.Provider>
);
