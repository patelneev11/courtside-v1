"use client";

import { Button, ScreenContainer, Text } from "@courtside/ui/web";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { api, type Account } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { Feedback, useResource } from "./Phase2";
import "./phase2.css";

const navigation = [
  ["Home", "/home"], ["Book", "/book"], ["Public Courts", "/public-courts"], ["Challenges", "/play"], ["AI Coach", "/ai-coach"],
  ["Feed", "/feed"], ["Profile", "/profile"], ["Coach Dashboard", "/coach"],
] as const;

const AccountContext = createContext<Account | null>(null);
export const useAccount = () => useContext(AccountContext);

const compactQuery = "(max-width: 767px)";
const isCompact = () => window.matchMedia?.(compactQuery).matches ?? false;
function subscribeCompact(onChange: () => void) {
  const query = window.matchMedia?.(compactQuery);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

export function AppNav({ account }: { account: Account }) {
  const pathname = usePathname();
  const isCoach = account.roles.includes("coach");
  const isPlayer = account.roles.includes("player");
  const compact = useSyncExternalStore(subscribeCompact, isCompact, () => false);
  const items = navigation.filter(([, href]) => (href !== "/coach" || isCoach) &&
    ((href !== "/play" && href !== "/feed" && href !== "/public-courts") || isPlayer));
  const primary = compact ? ["/home", "/book", "/play", "/public-courts"].flatMap((path) =>
    items.filter(([, href]) => href === path)) : items;
  const more = items.filter(([, href]) => href !== "/home" && href !== "/book" && href !== "/public-courts");
  const link = (name: string, href: string, url = href, markCurrent = true) => {
    const current = pathname === href || pathname.startsWith(href + "/") ||
      (href === "/book" && (pathname.startsWith("/coaches") || pathname.startsWith("/bookings")));
    return <li key={href}><Link href={url} aria-current={markCurrent && current ? "page" : undefined}>{name}</Link></li>;
  };
  return (
    <nav aria-label="Main navigation" className="cs-nav">
      <ul>
        {primary.map(([name, href]) => {
          if (href === "/play") return compact ? link("Play", href, "/play?tab=leagues") : link(name, href, "/play?tab=challenges");
          if (compact && href === "/public-courts") return link("Courts", href);
          return link(name, href);
        })}
        {compact && <li><details className="cs-nav-more" key={pathname} onKeyDown={(event) => {
          if (event.key !== "Escape" || !event.currentTarget.open) return;
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }}>
          <summary>More</summary>
          <ul onClick={(event) => {
            if (!(event.target instanceof Element) || !event.target.closest("a")) return;
            const menu = event.currentTarget.parentElement as HTMLDetailsElement;
            menu.open = false;
          }}>
            {more.map(([name, href]) => link(name, href, href === "/play" ? "/play?tab=challenges" : href, href !== "/play"))}
          </ul>
        </details></li>}
      </ul>
    </nav>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const session = useResource(api.me, "account");
  const router = useRouter();
  const expired = session.error instanceof AuthError && session.error.code === "UNAUTHENTICATED";
  useEffect(() => {
    if (expired) router.replace("/sign-in");
  }, [expired, router]);

  return (
    <div className={session.data ? "cs-shell cs-shell-signed-in" : "cs-shell"}>
      <a className="cs-skip cs-link" href="#app-content">Skip to content</a>
      {session.data && <header className="cs-header"><span className="cs-brand">Courtside</span><AppNav account={session.data} /></header>}
      <ScreenContainer>
        <div id="app-content" className="cs-content cs-stack" tabIndex={-1}>
          {!session.data && <Text variant="display">Courtside</Text>}
          <Feedback
            loading={session.loading || expired ? "Checking your session…" : undefined}
            error={session.error && !expired ? "We couldn’t load your account. Try again." : undefined}
          />
          {!!session.error && !expired && <div><Button onPress={session.retry}>Try again</Button></div>}
          {session.data && <AccountContext.Provider value={session.data}>{children}</AccountContext.Provider>}
        </div>
      </ScreenContainer>
    </div>
  );
}
