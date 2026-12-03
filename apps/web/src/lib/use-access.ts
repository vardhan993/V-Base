import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/lib/store";
import type { AccessInfo } from "@/lib/crm-api";

/**
 * The server's permission matrix, cached per signed-in user.
 *
 * This only decides what to *render*. The API enforces the same list on every
 * request, so hiding a button is a convenience, never the control.
 *
 * The cache is keyed by user id: signing out and back in as someone else in the
 * same tab must not keep showing the previous user's permissions.
 */
let cached: { userId: number | null; access: AccessInfo } | null = null;
let pending: { userId: number | null; request: Promise<AccessInfo> } | null = null;

function loadAccess(userId: number | null): Promise<AccessInfo> {
  if (cached && cached.userId === userId) return Promise.resolve(cached.access);
  if (pending && pending.userId === userId) return pending.request;

  const entry = {
    userId,
    request: api
      .get<AccessInfo>("/crm/access")
      .then((access) => {
        cached = { userId, access };
        return access;
      })
      .finally(() => {
        if (pending === entry) pending = null;
      }),
  };
  pending = entry;
  return entry.request;
}

export function useAccess() {
  const userId = (useAuthStore((state) => state.user?.id) ?? null) as number | null;
  const [access, setAccess] = useState<AccessInfo | null>(
    cached && cached.userId === userId ? cached.access : null,
  );

  useEffect(() => {
    let cancelled = false;
    setAccess(cached && cached.userId === userId ? cached.access : null);
    loadAccess(userId)
      .then((data) => {
        if (!cancelled) setAccess(data);
      })
      .catch(() => {
        // Signed-out or restricted users simply keep the conservative default.
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  return {
    access,
    loading: access === null,
    can: (permission: string) => Boolean(access?.permissions.includes(permission)),
  };
}
