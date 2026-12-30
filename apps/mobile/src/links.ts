/** ADR 0011: courtside:// and HTTPS app links. Only these product paths are accepted. */
const tabs: Record<string, string> = {
  home: "Home", book: "Book", play: "Play", "public-courts": "Courts", courts: "Courts", challenges: "Challenges",
  leaderboards: "Challenges", "ai-coach": "AI Coach", profile: "Profile",
};

export type AppLink = { screen: "sign-in" | "sign-up" | "app"; tab: string };

function productTab(path: string | null) {
  if (!path?.startsWith("/") || path.startsWith("//") || /\\|%2f|%5c/i.test(path)) return "Home";
  return tabs[path.replace(/^\/(app\/)?/, "").split(/[/?#]/)[0]] ?? "Home";
}

export function parseAppLink(url: string): AppLink | undefined {
  const [, rest = ""] = /^[a-z][a-z0-9+.-]*:\/\/(.*)$/i.exec(url) ?? [];
  // courtside://sign-in has no host; https://host/sign-in does.
  const location = /^https?:/i.test(url) ? rest.slice(rest.indexOf("/") < 0 ? rest.length : rest.indexOf("/")) : `/${rest.replace(/^\/+/, "")}`;
  const [beforeHash, hash = ""] = location.split(/#(.*)/s);
  const [path, query = ""] = beforeHash.split(/\?(.*)/s);
  const next = new URLSearchParams(query).get("next");
  const route = path.replace(/\/+$/, "");
  // Google's web reply lands on the root, the only page a static export serves.
  const googleReply = !route && /^https?:/i.test(url) && /(^|&)(id_token|error)=/.test(hash) && /(^|&)state=/.test(hash);
  if (googleReply) return { screen: "sign-in", tab: "Home" };
  if (route === "/sign-in" || route === "/sign-up") return { screen: route === "/sign-in" ? "sign-in" : "sign-up", tab: productTab(next) };
  if (route === "/app" || route.startsWith("/app/")) return { screen: "app", tab: productTab(route) };
}
