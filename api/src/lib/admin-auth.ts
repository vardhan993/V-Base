import type { AppContext, AppEnv, Caller } from "./types";
import { ApiError } from "./http";
import { requireCaller } from "./auth";

export async function requireAdmin(c: AppContext): Promise<Caller> {
  const caller = await requireCaller(c);
  if (!caller.isPlatformAdmin || (caller.supportAccess && !caller.isPlatformOwner)) {
    throw new ApiError(403, "FORBIDDEN", "Platform administrator access is required.");
  }
  return caller;
}

export async function requirePlatformOwner(c: AppContext): Promise<Caller> {
  const caller = await requireCaller(c);
  if (!caller.isPlatformOwner) {
    throw new ApiError(403, "FORBIDDEN", "Platform owner access is required.");
  }
  return caller;
}

export function adminActor(caller: Caller): { uid: string; email: string } {
  return { uid: caller.uid, email: caller.email };
}

export type { AppEnv };
