"use client";

import { Button, ScreenContainer, Text } from "@courtside/ui/web";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, type ReactNode } from "react";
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

export function AppNav({ account }: { account: Account }) {
  const pathname = usePathname();
  const isCoach = account.roles.includes("coach");
  const isPlayer = account.roles.includes("player");
  return (
    <nav aria-label="Main navigation" className="cs-nav">
      <ul>
        {navigation.filter(([, href]) => (href !== "/coach" || isCoach) &&
          ((href !== "/play" && href !== "/feed" && href !== "/public-courts") || isPlayer)).map(([name, href]) => {
          const current = pathname === href || pathname.startsWith(href + "/") ||
            (href === "/book" && (pathname.startsWith("/coaches") || pathname.startsWith("/bookings")));
          return <li key={href}><Link href={href} aria-current={current ? "page" : undefined}>{name}</Link></li>;
        })}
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
