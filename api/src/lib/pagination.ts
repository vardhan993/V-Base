export interface PageParams {
  pageSize: number;
  cursor?: string;
}

export interface PageResult<T> {
  items: T[];
  nextCursor?: string;
  hasMore: boolean;
}

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

export function parsePageParams(url: URLSearchParams, defaultSize = DEFAULT_PAGE_SIZE): PageParams {
  const raw = Number(url.get("pageSize") || url.get("limit") || defaultSize);
  const pageSize = Number.isFinite(raw) ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(raw))) : defaultSize;
  const cursor = url.get("cursor") || undefined;
  return { pageSize, cursor };
}

export function encodeCursor(value: Record<string, unknown>): string {
  return btoa(unescape(encodeURIComponent(JSON.stringify(value))));
}

export function decodeCursor<T = Record<string, unknown>>(cursor?: string): T | undefined {
  if (!cursor) return undefined;
  try {
    return JSON.parse(decodeURIComponent(escape(atob(cursor)))) as T;
  } catch {
    return undefined;
  }
}

// Slices an already-sorted array by a deterministic cursor field. Use this for
// small collections; large collections should use Firestore cursors.
export function paginateByField<T extends Record<string, any>>(
  rows: T[],
  params: PageParams,
  cursorField: string
): PageResult<T> {
  const cursor = decodeCursor<{ v: unknown }>(params.cursor);
  let start = 0;
  if (cursor) {
    const idx = rows.findIndex((r) => r[cursorField] === cursor.v);
    start = idx >= 0 ? idx + 1 : 0;
  }
  const items = rows.slice(start, start + params.pageSize);
  const last = items[items.length - 1];
  const hasMore = start + items.length < rows.length;
  return {
    items,
    hasMore,
    nextCursor: hasMore && last ? encodeCursor({ v: last[cursorField] }) : undefined,
  };
}
