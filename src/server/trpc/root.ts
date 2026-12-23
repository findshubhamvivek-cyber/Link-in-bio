import { createCallerFactory, createTRPCRouter } from "./init";
import { accountRouter } from "./routers/account";
import { adminRouter } from "./routers/admin";
import { analyticsRouter } from "./routers/analytics";
import { billingRouter } from "./routers/billing";
import { blockRouter } from "./routers/block";
import { couponRouter } from "./routers/coupon";
import { profileRouter } from "./routers/profile";
import { reportRouter } from "./routers/report";
import { uploadRouter } from "./routers/upload";
import { workspaceRouter } from "./routers/workspace";

export const appRouter = createTRPCRouter({
  workspace: workspaceRouter,
  profile: profileRouter,
  block: blockRouter,
  coupon: couponRouter,
  upload: uploadRouter,
  report: reportRouter,
  billing: billingRouter,
  analytics: analyticsRouter,
  account: accountRouter,
  admin: adminRouter,
});

export type AppRouter = typeof appRouter;
export const createCaller = createCallerFactory(appRouter);
