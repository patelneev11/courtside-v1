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
  const [path, query = ""] = location.split("#")[0].split(/\?(.*)/s);
  const next = new URLSearchParams(query).get("next");
  const route = path.replace(/\/+$/, "");
  if (route === "/sign-in" || route === "/sign-up") return { screen: route === "/sign-in" ? "sign-in" : "sign-up", tab: productTab(next) };
  if (route === "/app" || route.startsWith("/app/")) return { screen: "app", tab: productTab(route) };
}
