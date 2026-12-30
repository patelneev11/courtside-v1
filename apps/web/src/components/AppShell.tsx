"use client";

import { Button, Icon, Logo, Text, ThemeProvider } from "@courtside/ui/web";
import { toCssVariables, type ThemeMode } from "@courtside/ui/tokens";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { api, type Account } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { Feedback, planName, useResource } from "./Phase2";
import "./phase2.css";
import "./product.css";

const navigation = [
  ["Home", "/home", "home"], ["Book", "/book", "calendar"], ["Public Courts", "/public-courts", "mapPin"],
  ["Challenges", "/play", "trophy"], ["AI Coach", "/ai-coach", "sparkles"], ["Analytics", "/analytics", "barChart"],
  ["Feed", "/feed", "users"], ["Profile", "/profile", "user"], ["Coach Dashboard", "/coach", "racquet"],
] as const;

const homeIcon = "M3 11 12 4l9 7v9h-7v-6h-4v6H3z";
const sidebarIcon = "M4 4h16v16H4z M9 4v16 M16 9l-3 3 3 3";
const darkQuery = "(prefers-color-scheme: dark)";
const themeEvent = "courtside-product-theme";
const themeKey = "courtside:product-theme";

function readMode(): ThemeMode {
  try {
    const stored = sessionStorage.getItem(themeKey);
    if (stored === "light" || stored === "dark") return stored;
  } catch {}
  return window.matchMedia?.(darkQuery).matches ? "dark" : "light";
}

function subscribeMode(change: () => void) {
  const media = window.matchMedia?.(darkQuery);
  media?.addEventListener("change", change);
  window.addEventListener(themeEvent, change);
  return () => {
    media?.removeEventListener("change", change);
    window.removeEventListener(themeEvent, change);
  };
}

function OutlineIcon({ path }: { path: string }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
}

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
    ((href !== "/play" && href !== "/feed" && href !== "/public-courts" && href !== "/analytics") || isPlayer));
  const primary = compact ? ["/home", "/book", "/play", "/public-courts"].flatMap((path) =>
    items.filter(([, href]) => href === path)) : items;
  const more = items.filter(([, href]) => href !== "/home" && href !== "/book" && href !== "/public-courts");
  const link = (name: string, href: string, icon: (typeof navigation)[number][2], url = href, markCurrent = true) => {
    const current = pathname === href || pathname.startsWith(href + "/") ||
      (href === "/play" && pathname === "/challenge") ||
      (href === "/book" && (pathname.startsWith("/coaches") || pathname.startsWith("/bookings")));
    return <li key={href}><Link href={url} title={name} aria-label={name} aria-current={markCurrent && current ? "page" : undefined}>
      {!compact && (icon === "home" ? <OutlineIcon path={homeIcon} /> : <Icon name={icon} />)}
      <span className="cs-nav-label">{name}</span>
    </Link></li>;
  };
  return (
    <nav aria-label="Main navigation" className="cs-nav">
      <ul>
        {primary.map(([name, href, icon]) => {
          if (href === "/play") return compact ? link("Play", href, icon, "/play?tab=leagues") : link(name, href, icon, "/challenge");
          if (compact && href === "/public-courts") return link("Courts", href, icon);
          return link(name, href, icon);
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
            {more.map(([name, href, icon]) => link(name, href, icon, href === "/play" ? "/play?tab=challenges" : href, href !== "/play"))}
          </ul>
        </details></li>}
      </ul>
    </nav>
  );
}

function AppSidebar({ account, collapsed, toggleSidebar, mode, toggleMode }: {
  account: Account; collapsed: boolean; toggleSidebar: () => void; mode: ThemeMode; toggleMode: () => void;
}) {
  const memberships = useResource(api.entitlements, account.id ?? null);
  const plan = memberships.data?.playerMembership ?? memberships.data?.coachMembership;
  const name = account.name?.trim() || "Your account";
  const initials = account.name?.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  return <aside className="cs-product-sidebar">
    <div className="cs-sidebar-brand">
      <Link href="/home" aria-label="Courtside home"><Logo variant={collapsed ? "emblem" : "lockup"} size="sm" /></Link>
      <button type="button" className="cs-sidebar-toggle" aria-label={toggleLabel} title={toggleLabel}
        aria-expanded={!collapsed} onClick={toggleSidebar}><OutlineIcon path={sidebarIcon} /></button>
    </div>
    <AppNav account={account} />
    <div className="cs-sidebar-footer">
      <section className="cs-sidebar-plan" aria-label="Your plan">
        <p className="cs-product-kicker">{plan ? planName(plan.tier) : "Membership"}</p>
        <p>{memberships.loading ? "Loading plan…" : memberships.error ? "Plan details unavailable." :
          plan ? "Review membership and billing." : "No active plan."}</p>
        <Link className="cs-product-button cs-product-ghost" href="/profile#membership">Manage plan</Link>
      </section>
      <div className="cs-sidebar-account">
        <Link className="cs-sidebar-avatar" href="/profile" aria-label="Your profile">{initials || <Icon name="user" />}</Link>
        <div className="cs-sidebar-name">{name}</div>
        <button type="button" className="cs-theme-switch" aria-label="Switch day or night session"
          aria-pressed={mode === "dark"} onClick={toggleMode}>{mode === "dark" ? "Night" : "Day"}</button>
      </div>
    </div>
  </aside>;
}

export function AppShell({ children }: { children: ReactNode }) {
  const session = useResource(api.me, "account");
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [localMode, setLocalMode] = useState<ThemeMode>();
  const preference = useSyncExternalStore<ThemeMode>(subscribeMode, readMode, () => "light");
  const mode = localMode ?? preference;
  const expired = session.error instanceof AuthError && session.error.code === "UNAUTHENTICATED";
  useEffect(() => {
    if (expired) router.replace("/sign-in");
  }, [expired, router]);

  function toggleMode() {
    const next = mode === "dark" ? "light" : "dark";
    try {
      sessionStorage.setItem(themeKey, next);
      window.dispatchEvent(new Event(themeEvent));
    } catch { setLocalMode(next); }
  }

  return <ThemeProvider mode={mode}>
    <div className={session.data ? "cs-shell cs-shell-signed-in cs-product" : "cs-shell cs-product"}
      data-theme={mode === "dark" ? "night" : "day"} data-sidebar-collapsed={collapsed}
      style={toCssVariables(mode) as CSSProperties}>
      <a className="cs-skip cs-link" href="#app-content">Skip to content</a>
      {session.data && <AppSidebar account={session.data} collapsed={collapsed} toggleSidebar={() => setCollapsed(!collapsed)} mode={mode} toggleMode={toggleMode} />}
      <main>
        <div id="app-content" className="cs-content cs-stack" tabIndex={-1}>
          {!session.data && <Text variant="display">Courtside</Text>}
          <Feedback
            loading={session.loading || expired ? "Checking your session…" : undefined}
            error={session.error && !expired ? "We couldn’t load your account. Try again." : undefined}
          />
          {!!session.error && !expired && <div><Button onPress={session.retry}>Try again</Button></div>}
          {session.data && <AccountContext.Provider value={session.data}>{children}</AccountContext.Provider>}
        </div>
      </main>
    </div>
  </ThemeProvider>;
}
