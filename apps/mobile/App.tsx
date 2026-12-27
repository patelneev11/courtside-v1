import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, useColorScheme, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { useFonts, Inter_400Regular, Inter_600SemiBold, Inter_700Bold } from "@expo-google-fonts/inter";
import { StatusBar } from "expo-status-bar";
import { Button, ScreenContainer, ThemeProvider } from "@courtside/ui/native";
import { getTheme, spacing, typeScale, type ThemeMode } from "@courtside/ui/tokens";
import jetBrainsMono from "./assets/JetBrainsMono-SemiBold.ttf";
import { ApiError, getSession, signOut, type Account, type BearerLogin, type SignUpRole } from "./src/api/auth";
import { getPlayerProfile, type PlayerProfile } from "./src/api/profiles";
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
import { WelcomeScreen } from "./src/screens/WelcomeScreen";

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
  const expiredTokenCleanup = useRef<Promise<void> | undefined>(undefined);
  const [safetyRevision, setSafetyRevision] = useState({ feed: 0, play: 0, profile: 0 });
  const refreshSafety = (source: keyof typeof safetyRevision) => {
    setSafetyRevision((revision) => ({ ...revision, [source]: revision[source] + 1 }));
  };
  const [fontsLoaded, fontError] = useFonts({
    Inter: Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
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
      try {
        await signOut(session.accessToken);
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.code === "UNAUTHENTICATED")) throw cause;
      }
      await clearAccessToken();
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
      <Text style={{ ...typeScale.subheading, fontFamily: "Inter", color: getTheme(mode).text }}>Courtside</Text>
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
          {session && (ownerProfile || skippedSetup || !setupRole) ? (
            <AppShell header={header} justSetUp={justSetUp} initialTab={expiredFeed ? "Feed" : "Book"}
              extra={[
                ...(session.session.account.roles.includes("player") ? [{
                  name: "AI Coach",
                  render: (active: boolean, go: (tab: string) => void) => <AiCoachScreen token={session.accessToken}
                    userId={session.session.account.id} isMinor={session.session.account.isMinor} active={active}
                    onSeePlans={() => go("Profile")} />,
                }] : []),
                ...(session.session.account.roles.includes("coach") ? [{
                  name: "Schedule",
                  render: (_active: boolean, go: (tab: string) => void) => <CoachClassesScreen token={session.accessToken}
                    isMinor={session.session.account.isMinor} onSetUpPayouts={() => go("Earnings")} />,
                }, {
                  name: "Earnings",
                  render: (active: boolean) => <EarningsScreen token={session.accessToken}
                    isMinor={session.session.account.isMinor} active={active} />,
                }] : []),
              ]}
              book={(onSeePlans) => <BookScreen token={session.accessToken} canBookCourts={session.session.account.roles.includes("player")}
                isMinor={session.session.account.isMinor} profile={ownerProfile} onSeePlans={onSeePlans} />}
              play={session.session.account.roles.includes("player") ? (active) => <PlayScreen token={session.accessToken}
                account={session.session.account} active={active} safetyRevision={safetyRevision.feed + safetyRevision.play + safetyRevision.profile}
                externalSafetyRevision={safetyRevision.feed + safetyRevision.profile}
                onBlocked={() => refreshSafety("play")} onRatingChanged={refreshRating} /> : undefined}
              feed={session.session.account.roles.includes("player") ? (
                <FeedScreen key={session.accessToken} token={session.accessToken}
                  isMinor={session.session.account.isMinor} initialRoute={expiredFeed?.route}
                  safetyRevision={safetyRevision.play + safetyRevision.profile} onSafetyChanged={() => refreshSafety("feed")}
                  onSessionExpired={(route) => expireFeed(session.accessToken, route)} />
              ) : undefined}
              profile={(active) => <ProfileScreen account={session.session.account} role={setupRole} token={session.accessToken}
                profile={ownerProfile} onSaved={saveProfile} onSignedOut={leaveAccount} active={active}
                safetyRevision={safetyRevision.feed + safetyRevision.play} onUnblocked={() => refreshSafety("profile")} onRatingRead={syncRating} />}
            />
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
                ) : screen === "sign-in" ? (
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
                      updateSession(login);
                    }}
                    onSwitch={() => { setRegistration(undefined); setExpiredFeed(undefined); setScreen(signupAgeBlocked ? "sign-up" : "choose-role"); }}
                  />
                ) : (
                  <WelcomeScreen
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
                )}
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
