import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { currentHomologationRuntimeEnabled } from "../../shared/homologationProfiles";
import { assertHomologationRouteAccess } from "../qaAccessGate";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const router = t.router;
export const mergeRouters = t.mergeRouters;
export const publicProcedure = t.procedure;

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }
  // A QA operator must never inherit unrestricted actions from the legacy
  // operationalRole. The allowlist is checked before any protected handler.
  if (currentHomologationRuntimeEnabled()) {
    await assertHomologationRouteAccess(ctx.user.id, opts.path);
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = t.procedure.use(requireUser);

export const adminProcedure = t.procedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    if (!ctx.user || ctx.user.role !== 'admin') {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    // Administrative procedures must honor the same QA route allowlist.
    if (currentHomologationRuntimeEnabled()) {
      await assertHomologationRouteAccess(ctx.user.id, opts.path);
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  }),
);
