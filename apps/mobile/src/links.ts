import { Platform } from "react-native";

/** ADR 0011: courtside:// and HTTPS app links. Only these product paths are accepted. */
const tabs: Record<string, string> = {
  home: "Home", book: "Book", play: "Play", "public-courts": "Courts", challenge: "Challenges", "ai-coach": "AI Coach", profile: "Profile",
};

export type AppLink = { screen: "sign-in" | "sign-up" | "app"; tab: string };

function productTab(path: string | null) {
  if (!path?.startsWith("/") || path.startsWith("//") || /\\|%2f|%5c/i.test(path)) return "Home";
  return tabs[path.replace(/^\/(app\/)?/, "").split(/[/?#]/)[0]] ?? "Home";
}

/** The app's own scheme, the verified HTTPS host, or on web the page's own origin. */
function trusted(url: string) {
  if (/^courtside:\/\//i.test(url)) return true;
  const host = process.env.EXPO_PUBLIC_APP_LINK_HOST?.trim().toLowerCase();
  const [, scheme, authority = ""] = /^(https?):\/\/([^/?#]*)/i.exec(url) ?? [];
  if (!scheme) return false;
  if (scheme.toLowerCase() === "https" && !!host && authority.toLowerCase() === host) return true;
  return Platform.OS === "web" && `${scheme}://${authority}`.toLowerCase() === window.location.origin.toLowerCase();
}

export function parseAppLink(url: string): AppLink | undefined {
  if (!trusted(url)) return undefined;
  const [, rest = ""] = /^[a-z]+:\/\/(.*)$/i.exec(url) ?? [];
  // courtside://sign-in has no host; https://host/sign-in does.
  const location = /^https?:/i.test(url) ? rest.slice(rest.indexOf("/") < 0 ? rest.length : rest.indexOf("/")) : `/${rest.replace(/^\/+/, "")}`;
  const [path, query = ""] = location.split("#")[0].split(/\?(.*)/s);
  const next = new URLSearchParams(query).get("next");
  const route = path.replace(/\/+$/, "");
  // The API's Google callback sends new web accounts here to finish registering.
  if (route === "/auth/google/complete") return { screen: "sign-in", tab: "Home" };
  if (route === "/sign-in" || route === "/sign-up") return { screen: route === "/sign-in" ? "sign-in" : "sign-up", tab: productTab(next) };
  if (route === "/app" || route.startsWith("/app/")) return { screen: "app", tab: productTab(route) };
}
