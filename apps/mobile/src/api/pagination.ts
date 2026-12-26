export type Page<T> = { items: T[]; nextCursor: string | null };
export type PageQuery = { cursor?: string; limit?: number };

export function withQuery(path: string, query: Record<string, string | number | undefined>) {
  const entries = Object.entries(query).flatMap(([key, value]) =>
    value === undefined ? [] : [`${encodeURIComponent(key)}=${encodeURIComponent(value)}`]);
  return entries.length ? `${path}?${entries.join("&")}` : path;
}
