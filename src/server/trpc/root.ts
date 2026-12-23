import { createCallerFactory, createTRPCRouter } from "./init";
import { adminRouter } from "./routers/admin";
import { blockRouter } from "./routers/block";
import { profileRouter } from "./routers/profile";
import { reportRouter } from "./routers/report";
import { uploadRouter } from "./routers/upload";
import { workspaceRouter } from "./routers/workspace";

export const appRouter = createTRPCRouter({
  workspace: workspaceRouter,
  profile: profileRouter,
  block: blockRouter,
  upload: uploadRouter,
  report: reportRouter,
  admin: adminRouter,
});

export type AppRouter = typeof appRouter;
export const createCaller = createCallerFactory(appRouter);
