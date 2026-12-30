import { createCallerFactory, createTRPCRouter } from "./init";
import { accountRouter } from "./routers/account";
import { adminRouter } from "./routers/admin";
import { aiRouter } from "./routers/ai";
import { analyticsRouter } from "./routers/analytics";
import { apiKeyRouter } from "./routers/api-key";
import { billingRouter } from "./routers/billing";
import { blockRouter } from "./routers/block";
import { couponRouter } from "./routers/coupon";
import { domainRouter } from "./routers/domain";
import { espRouter } from "./routers/esp";
import { formRouter } from "./routers/form";
import { instagramRouter } from "./routers/instagram";
import { profileRouter } from "./routers/profile";
import { qrRouter } from "./routers/qr";
import { reportRouter } from "./routers/report";
import { shortlinkRouter } from "./routers/shortlink";
import { tabRouter } from "./routers/tab";
import { uploadRouter } from "./routers/upload";
import { workspaceRouter } from "./routers/workspace";

export const appRouter = createTRPCRouter({
  workspace: workspaceRouter,
  profile: profileRouter,
  block: blockRouter,
  tab: tabRouter,
  form: formRouter,
  domain: domainRouter,
  shortlink: shortlinkRouter,
  qr: qrRouter,
  instagram: instagramRouter,
  apiKey: apiKeyRouter,
  esp: espRouter,
  ai: aiRouter,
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
