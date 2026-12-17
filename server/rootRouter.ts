import { mergeRouters, router } from "./_core/trpc";
import {createMobileFieldSnapshotRouter} from "./mobileFieldSnapshotRouter";
import { assetInventoryRouter } from "./assetInventoryRouter";
import { createDispatchRouter } from "./dispatchRouter";
import { dispatchRouterDependencies } from "./dispatchRuntime";
import { createFormsTrpcRouter } from "./forms/formsTrpcRouter";
import { formsRuntimeContextFactory } from "./forms/formsRuntimeContext";
import { typedTenantAwareAppRouter } from "./typedTenantAwareAppRouter";
import { createWorkspaceRouter } from "./routers/workspace";
import { createWorkShiftSchedulesRouter } from "./workShiftSchedulesRouter";
import { workShiftSchedulesRouterDependencies } from "./workShiftSchedulesRuntime";
import { createWorkShiftOperationsRouter } from "./workShiftOperationsRouter";
import { workShiftOperationsRouterDependencies } from "./workShiftOperationsRuntime";
import { workspaceRouterDependencies } from "./workspace/workspaceRuntime";
import { createWorkflowSlaAdminReplayRouter } from "./workflow/workflowSlaAdminReplayRouter";
import { createWorkflowSlaOperationalRouter } from "./workflow/workflowSlaOperationalRouter";

const workShiftSchedulesRoot = router({ workShiftSchedules: createWorkShiftSchedulesRouter(workShiftSchedulesRouterDependencies) });
const dispatchRoot = router({ dispatch: createDispatchRouter(dispatchRouterDependencies) });
const workShiftOperationsRoot = router({ workShiftOperations: createWorkShiftOperationsRouter(workShiftOperationsRouterDependencies) });
const formsRoot = router({ forms: createFormsTrpcRouter(formsRuntimeContextFactory) });
const workspaceRoot = router({ workspace: createWorkspaceRouter(workspaceRouterDependencies) });
const assetInventoryRoot = router({ assetInventory: assetInventoryRouter });
const workflowSlaAdminReplayRoot = router({ workflowSlaAdminReplay: createWorkflowSlaAdminReplayRouter() });
const workflowSlaOperationalRoot = router({ workflowSlaOperational: createWorkflowSlaOperationalRouter() });

const mobileFieldRoot=router({mobileField:createMobileFieldSnapshotRouter()});

export const rootRouter = mergeRouters(
  typedTenantAwareAppRouter,
  mobileFieldRoot,
  workShiftSchedulesRoot,
  dispatchRoot,
  workShiftOperationsRoot,
  formsRoot,
  workspaceRoot,
  assetInventoryRoot,
  workflowSlaAdminReplayRoot,
  workflowSlaOperationalRoot,
);
export type RootRouter = typeof rootRouter;
