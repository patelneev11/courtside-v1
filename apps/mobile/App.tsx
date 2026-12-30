import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Platform, useColorScheme, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { useFonts, Inter_400Regular, Inter_600SemiBold, Inter_700Bold, Inter_800ExtraBold } from "@expo-google-fonts/inter";
import { StatusBar } from "expo-status-bar";
import { Alert, Button, ScreenContainer, ThemeProvider } from "@courtside/ui/native";
import { getTheme, spacing, type ThemeMode } from "@courtside/ui/tokens";
import jetBrainsMono from "./assets/JetBrainsMono-SemiBold.ttf";
import { ApiError, finishPendingLogout, getSession, signOut, type Account, type BearerLogin, type SignUpRole } from "./src/api/auth";
import { getPlayerProfile, type PlayerProfile } from "./src/api/profiles";
import { cookieSession, setCsrfToken } from "./src/api/client";
import { setLogoutPending } from "./src/api/pending-logout";
import { clearAccessToken, readAccessToken, storeAccessToken } from "./src/api/session-storage";
import { AiCoachScreen } from "./src/screens/AiCoachScreen";
import { AppShell } from "./src/screens/AppShell";
import { BookScreen } from "./src/screens/BookScreen";
import { ChooseRoleScreen } from "./src/screens/ChooseRoleScreen";
import { CoachClassesScreen } from "./src/screens/CoachClassesScreen";
import { EarningsScreen } from "./src/screens/EarningsScreen";
import { FeedScreen, type FeedRoute } from "./src/screens/FeedScreen";
import { ProfileScreen } from "./src/screens/ProfileScreen";
import { PlayScreen } from "./src/screens/PlayScreen";
import { loadProfile, type OwnerProfile } from "./src/screens/profile-data";
import { SignInScreen } from "./src/screens/SignInScreen";
import { SignupAgeNotice, SignUpScreen } from "./src/screens/SignUpScreen";
import { SetupScreen } from "./src/screens/SetupScreen";
import { BrandMark } from "./src/design/BrandMark";
import { parseAppLink } from "./src/links";
import { ChallengeScreen } from "./src/screens/ChallengeScreen";
import { CourtsScreen } from "./src/screens/CourtsScreen";
import { HomeScreen } from "./src/screens/HomeScreen";
import { MarketingScreen } from "./src/screens/marketing/MarketingScreen";

export default function App() {
  const systemMode = useColorScheme();
  const [override, setOverride] = useState<ThemeMode>();
  const [screen, setScreen] = useState<"welcome" | "choose-role" | "sign-up" | "sign-in" | "setup">("welcome");
  const [hasLeftWelcome, setHasLeftWelcome] = useState(false);
  const [signupRole, setSignupRole] = useState<SignUpRole>();
  const [session, setSession] = useState<BearerLogin>();
  useEffect(() => {
    if (screen !== "welcome" || session) setHasLeftWelcome(true);
  }, [screen, session]);
  const currentSession = useRef<BearerLogin | undefined>(undefined);
  const updateSession = useCallback((next?: BearerLogin) => {
    currentSession.current = next;
    setSession(next);
  }, []);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionCheckFailed, setSessionCheckFailed] = useState(false);
  const [sessionCheck, setSessionCheck] = useState(0);
  const [registration, setRegistration] = useState<{ account: Account; role: SignUpRole }>();
  const [signupAgeBlocked, setSignupAgeBlocked] = useState(false);
  const [ownerProfile, setOwnerProfile] = useState<OwnerProfile | null>();
  const [profileCheckFailed, setProfileCheckFailed] = useState(false);
  const [profileCheck, setProfileCheck] = useState(0);
  const [skippedSetup, setSkippedSetup] = useState(false);
  const [justSetUp, setJustSetUp] = useState(false);
  const [expiredFeed, setExpiredFeed] = useState<{ accountId: string; route: FeedRoute; skippedSetup: boolean }>();
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [link, setLink] = useState<{ tab: string; id: number }>();
  const ageBlocked = useRef(false);
  ageBlocked.current = signupAgeBlocked;
  useEffect(() => {
    let live = true;
    function open(url: string | null) {
      if (!live) return;
      const target = url ? parseAppLink(url) : undefined;
      if (!target) return;
      setLink((last) => ({ tab: target.tab, id: (last?.id ?? 0) + 1 }));
      // A signed-in session ignores this; signed-out visitors land on the matching form.
      const next = target.screen !== "sign-up" ? "sign-in" : ageBlocked.current ? "sign-up" : "choose-role";
      setScreen((current) => current === "setup" ? current : next);
    }
    void Linking.getInitialURL?.()?.then(open);
    const subscription = Linking.addEventListener?.("url", ({ url }) => open(url));
    return () => { live = false; subscription?.remove(); };
  }, []);
  const expiredTokenCleanup = useRef<Promise<void> | undefined>(undefined);
  const [safetyRevision, setSafetyRevision] = useState({ feed: 0, play: 0, profile: 0 });
  const refreshSafety = (source: keyof typeof safetyRevision) => {
    setSafetyRevision((revision) => ({ ...revision, [source]: revision[source] + 1 }));
  };
  const [fontsLoaded, fontError] = useFonts({
    Inter: Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
    "JetBrains Mono": jetBrainsMono,
  });
  const mode = override ?? (systemMode === "dark" ? "dark" : "light");
  const nextMode = mode === "light" ? "dark" : "light";
  const setupAccount = session?.session.account ?? (screen === "setup" ? registration?.account : undefined);
  const setupRole = session
    ? (["coach", "player"] as const).find((role) => session.session.account.roles.includes(role))
    : registration?.role;
  const accessToken = session?.accessToken;
  const ratingRevision = useRef(0);
  const syncRating = useCallback(({ courtsideRating, ratingConfidence }: Pick<PlayerProfile, "courtsideRating" | "ratingConfidence">) => {
    if (!session || currentSession.current !== session) return;
    ratingRevision.current += 1;
    setOwnerProfile((profile) => profile && "courtsideRating" in profile && profile.userId === session.session.account.id
      ? { ...profile, courtsideRating, ratingConfidence } : profile);
  }, [session]);
  const refreshRating = useCallback(() => {
    if (!accessToken || setupRole !== "player") return;
    const revision = ++ratingRevision.current;
    getPlayerProfile(accessToken).then((profile) => {
      if (revision === ratingRevision.current) syncRating(profile);
    }, () => undefined);
  }, [accessToken, setupRole, syncRating]);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        // A session the person signed out of is never restored, only revoked.
        const revoked = await finishPendingLogout();
        if (!revoked) {
          if (active) setLogoutFailed(true);
          return;
        }
        const accessToken = await readAccessToken();
        if (!active || !accessToken) return;
        const session = await getSession(accessToken);
        if (active) updateSession({ transport: "bearer", accessToken, session });
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiError && error.code === "UNAUTHENTICATED") {
          await clearAccessToken().catch(() => undefined);
        } else {
          setSessionCheckFailed(true);
        }
      } finally {
        if (active) setCheckingSession(false);
      }
    }
    void restoreSession();
    return () => { active = false; };
  }, [sessionCheck, updateSession]);

  useEffect(() => {
    if (!accessToken || !setupRole) return;
    let active = true;
    loadProfile(accessToken, setupRole).then(
      (profile) => { if (active) setOwnerProfile(profile); },
      () => { if (active) setProfileCheckFailed(true); },
    );
    return () => { active = false; };
  }, [accessToken, setupRole, profileCheck]);

  async function leaveAccount() {
    if (session) {
      // Signing out on this device never waits on the server agreeing to revoke.
      await signOut(session.accessToken).catch((error: unknown) => {
        // Only the server can end a cookie session, so a failed browser sign-out is remembered and retried.
        if (session.accessToken !== cookieSession || (error instanceof ApiError && error.code === "UNAUTHENTICATED")) return;
        setLogoutPending(true);
        setLogoutFailed(true);
      });
      await clearAccessToken().catch(() => undefined);
      setCsrfToken(undefined);
    }
    setOwnerProfile(undefined);
    setProfileCheckFailed(false);
    setSkippedSetup(false);
    setJustSetUp(false);
    setExpiredFeed(undefined);
    updateSession();
    setRegistration(undefined);
    setScreen("welcome");
  }

  function expireFeed(token: string, route: FeedRoute) {
    const expired = currentSession.current;
    if (!expired || expired.accessToken !== token) return;
    setExpiredFeed({ accountId: expired.session.account.id, route, skippedSetup });
    updateSession();
    setRegistration(undefined);
    setOwnerProfile(undefined);
    setProfileCheckFailed(false);
    setSkippedSetup(false);
    setJustSetUp(false);
    setScreen("sign-in");
    expiredTokenCleanup.current = clearAccessToken().catch(() => undefined);
  }

  function saveProfile(profile: OwnerProfile, fromSetup = false) {
    if (!session || currentSession.current !== session || session.session.account.id !== profile.userId) return;
    setOwnerProfile(profile);
    if (fromSetup) setJustSetUp(true);
  }

  if (!fontsLoaded && !fontError) return null;

  const header = (
    <View style={styles.header}>
      <BrandMark mode={mode} />
      <Button variant="secondary" onPress={() => setOverride(nextMode)}>
        {nextMode === "dark" ? "Night Session" : "Day Session"}
      </Button>
    </View>
  );

  return (
    <SafeAreaProvider>
      <ThemeProvider mode={mode}>
        <SafeAreaView style={{ flex: 1, backgroundColor: getTheme(mode).background }}>
          <StatusBar style={mode === "dark" ? "light" : "dark"} />
          {!session && logoutFailed && <View style={{ padding: spacing.sm, gap: spacing.sm }}>
            <Alert variant="error">Courtside couldn't confirm you're signed out, so this browser may still be signed in.</Alert>
            <Button variant="secondary" onPress={() => void finishPendingLogout().then((done) => setLogoutFailed(!done))}>Retry sign out</Button>
          </View>}
          {session && (ownerProfile || skippedSetup || !setupRole) ? (
            <AppShell header={header} justSetUp={justSetUp} initialTab={expiredFeed ? "Challenges" : link?.tab ?? "Home"} request={link}
              extra={[
                ...(session.session.account.roles.includes("player") ? [{
                  name: "Home",
                  render: (active: boolean, go: (tab: string) => void) => active ? <HomeScreen key={session.accessToken}
                    token={session.accessToken} userId={session.session.account.id} isMinor={session.session.account.isMinor !== false}
                    safetyRevision={safetyRevision.feed + safetyRevision.play} go={go} /> : null,
                }, {
                  name: "Play",
                  render: (active: boolean) => <PlayScreen token={session.accessToken}
                    account={session.session.account} active={active} safetyRevision={safetyRevision.feed + safetyRevision.play + safetyRevision.profile}
                    externalSafetyRevision={safetyRevision.feed + safetyRevision.profile}
                    onBlocked={() => refreshSafety("play")} onRatingChanged={refreshRating} />,
                }, {
                  name: "Courts",
                  render: (_active: boolean, go: (tab: string) => void) => <CourtsScreen token={session.accessToken} eligible={session.session.account.adultEligible === true && session.session.account.isMinor === false}
                    onBookClub={() => go("Book")} />,
                }] : []),
                ...(session.session.account.roles.includes("player") ? [{
                  name: "AI Coach",
                  render: (active: boolean, go: (tab: string) => void) => <AiCoachScreen token={session.accessToken}
                    userId={session.session.account.id} isMinor={session.session.account.isMinor !== false} active={active}
                    onSeePlans={() => go("Profile")} />,
                }] : []),
                ...(session.session.account.roles.includes("coach") ? [{
                  name: "Schedule",
                  render: (_active: boolean, go: (tab: string) => void) => <CoachClassesScreen token={session.accessToken}
                    isMinor={session.session.account.isMinor !== false} onSetUpPayouts={() => go("Earnings")} />,
                }, {
                  name: "Earnings",
                  render: (active: boolean) => <EarningsScreen token={session.accessToken}
                    isMinor={session.session.account.isMinor !== false} active={active} />,
                }] : []),
              ]}
              book={(onSeePlans) => <BookScreen token={session.accessToken} canBookCourts={session.session.account.roles.includes("player")}
                isMinor={session.session.account.isMinor !== false} profile={ownerProfile} onSeePlans={onSeePlans} />}
              challenge={session.session.account.roles.includes("player") ? (shown) => <ChallengeScreen key={session.accessToken}
                token={session.accessToken} userId={session.session.account.id} isMinor={session.session.account.isMinor !== false} active={shown}
                safetyRevision={safetyRevision.feed + safetyRevision.play + safetyRevision.profile}
                initialSegment={expiredFeed ? "Activity" : undefined}
                activity={
                <FeedScreen key={session.accessToken} token={session.accessToken}
                  isMinor={session.session.account.isMinor !== false} initialRoute={expiredFeed?.route}
                  safetyRevision={safetyRevision.play + safetyRevision.profile} onSafetyChanged={() => refreshSafety("feed")}
                  onSessionExpired={(route) => expireFeed(session.accessToken, route)} />} /> : undefined}
              profile={(active) => <ProfileScreen account={session.session.account} role={setupRole} token={session.accessToken}
                profile={ownerProfile} onSaved={saveProfile} onSignedOut={leaveAccount} active={active}
                safetyRevision={safetyRevision.feed + safetyRevision.play} onUnblocked={() => refreshSafety("profile")} onRatingRead={syncRating} />}
            />
          ) : !setupAccount && screen === "welcome" ? (
            <MarketingScreen
              mode={mode}
              onToggleMode={() => setOverride(nextMode)}
              focusOnWeb={hasLeftWelcome}
              loading={checkingSession}
              sessionCheckFailed={sessionCheckFailed}
              onRetry={() => {
                setSessionCheckFailed(false);
                setCheckingSession(true);
                setSessionCheck((attempt) => attempt + 1);
              }}
              onSignUp={() => setScreen(signupAgeBlocked ? "sign-up" : "choose-role")}
              onSignIn={() => setScreen("sign-in")}
            />
          ) : !setupAccount && screen === "sign-in" ? (
            <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
              <View {...(Platform.OS === "web" ? { role: "main" } : {})}>
                <SignInScreen
                initialEmail={registration?.account.email ?? ""}
                accountCreated={!!registration}
                sessionExpired={!!expiredFeed}
                onAuthenticated={async (login) => {
                  await expiredTokenCleanup.current;
                  await storeAccessToken(login.accessToken);
                  setRegistration(undefined);
                  if (expiredFeed?.accountId === login.session.account.id) {
                    setSkippedSetup(expiredFeed.skippedSetup);
                  } else {
                    setExpiredFeed(undefined);
                  }
                  setLogoutFailed(false);
                  updateSession(login);
                }}
                ageBlocked={signupAgeBlocked}
                onAgeBlocked={() => { setSignupAgeBlocked(true); setScreen("sign-up"); }}
                onSwitch={() => { setRegistration(undefined); setExpiredFeed(undefined); setScreen(signupAgeBlocked ? "sign-up" : "choose-role"); }}
              />
              </View>
            </ScrollView>
          ) : <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
            <ScreenContainer>
              <View style={styles.content} {...(Platform.OS === "web" ? { role: "main" } : {})}>
                {header}
                {setupAccount ? (
                  <SetupScreen
                    key={session ? "authenticated" : "registered"}
                    account={setupAccount}
                    role={setupRole}
                    accessToken={accessToken}
                    checking={ownerProfile === undefined && !profileCheckFailed}
                    checkFailed={profileCheckFailed}
                    onRetry={() => { setProfileCheckFailed(false); setProfileCheck((value) => value + 1); }}
                    onSignIn={() => setScreen("sign-in")}
                    onSignedOut={leaveAccount}
                    onSkip={() => setSkippedSetup(true)}
                    onSaved={(profile) => saveProfile(profile, true)}
                  />
                ) : screen === "sign-up" && signupAgeBlocked ? (
                  <SignupAgeNotice onSignIn={() => setScreen("sign-in")} />
                ) : screen === "choose-role" ? (
                  <ChooseRoleScreen
                    onChoose={(role) => { setSignupRole(role); setScreen("sign-up"); }}
                    onBack={() => setScreen("welcome")}
                  />
                ) : screen === "sign-up" && signupRole ? (
                  <SignUpScreen
                    role={signupRole}
                    onRoleChange={setSignupRole}
                    onCreated={(account, role) => { setRegistration({ account, role }); setScreen("setup"); }}
                    onAgeBlocked={() => setSignupAgeBlocked(true)}
                    onSwitch={() => setScreen("sign-in")}
                  />
                ) : null}
              </View>
            </ScreenContainer>
          </ScrollView>}
        </SafeAreaView>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 1 },
  content: { gap: spacing.xl, width: "100%", maxWidth: 480, alignSelf: "center" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: spacing.sm },
});
