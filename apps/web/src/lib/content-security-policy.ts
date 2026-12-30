export function contentSecurityPolicy(
  scripts: string[],
  { connect = [], frames = [], media = [] }: { connect?: string[]; frames?: string[]; media?: string[] } = {},
) {
  return [
    "default-src 'self'",
    `script-src 'self' ${scripts.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://tile.openstreetmap.org",
    `connect-src ${["'self'", ...connect].join(" ")}`,
    "font-src 'self' data:",
    `media-src ${["'self'", "blob:", ...media].join(" ")}`,
    `frame-src ${frames.length ? frames.join(" ") : "'none'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
