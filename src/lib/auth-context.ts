import { AsyncLocalStorage } from "node:async_hooks";

const claimSignupStorage = new AsyncLocalStorage<{ allowClaimSignup: boolean }>();

export function runWithClaimSignupBypass<T>(fn: () => Promise<T>): Promise<T> {
  return claimSignupStorage.run({ allowClaimSignup: true }, fn);
}

export function isClaimSignupBypassActive(): boolean {
  return claimSignupStorage.getStore()?.allowClaimSignup === true;
}
