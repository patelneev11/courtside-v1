import { useEffect, useState } from "react";
import { useColorScheme, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { useFonts, Inter_400Regular, Inter_600SemiBold, Inter_700Bold } from "@expo-google-fonts/inter";
import { StatusBar } from "expo-status-bar";
import { Button, ScreenContainer, Text, ThemeProvider } from "@courtside/ui/native";
import { getTheme, spacing, type ThemeMode } from "@courtside/ui/tokens";
import { ApiError, getSession, type Account, type BearerLogin, type SignUpRole } from "./src/api/auth";
import { clearAccessToken, readAccessToken, storeAccessToken } from "./src/api/session-storage";
import { SignInScreen } from "./src/screens/SignInScreen";
import { SignupAgeNotice, SignUpScreen } from "./src/screens/SignUpScreen";
import { SetupScreen } from "./src/screens/SetupScreen";
import { WelcomeScreen } from "./src/screens/WelcomeScreen";

export default function App() {
  const systemMode = useColorScheme();
  const [override, setOverride] = useState<ThemeMode>();
  const [screen, setScreen] = useState<"welcome" | "sign-up" | "sign-in" | "setup">("welcome");
  const [session, setSession] = useState<BearerLogin>();
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionCheckFailed, setSessionCheckFailed] = useState(false);
  const [sessionCheck, setSessionCheck] = useState(0);
  const [registration, setRegistration] = useState<{ account: Account; role: SignUpRole }>();
  const [signupAgeBlocked, setSignupAgeBlocked] = useState(false);
  const [fontsLoaded, fontError] = useFonts({
    Inter: Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  const mode = override ?? (systemMode === "dark" ? "dark" : "light");
  const nextMode = mode === "light" ? "dark" : "light";

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const accessToken = await readAccessToken();
        if (!active || !accessToken) return;
        const session = await getSession(accessToken);
        if (active) setSession({ transport: "bearer", accessToken, session });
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
  }, [sessionCheck]);

  if (!fontsLoaded && !fontError) return null;

  const setupAccount = session?.session.account ?? (screen === "setup" ? registration?.account : undefined);
  const setupRole = session
    ? (["coach", "player"] as const).find((role) => session.session.account.roles.includes(role))
    : registration?.role;

  return (
    <SafeAreaProvider>
      <ThemeProvider mode={mode}>
        <SafeAreaView style={{ flex: 1, backgroundColor: getTheme(mode).background }}>
          <StatusBar style={mode === "dark" ? "light" : "dark"} />
          <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
            <ScreenContainer>
              <View style={styles.content}>
                <View style={styles.header}>
                  <Text variant="subheading">Courtside</Text>
                  <Button variant="secondary" onPress={() => setOverride(nextMode)}>
                    {nextMode === "dark" ? "Night Session" : "Day Session"}
                  </Button>
                </View>
                {setupAccount ? (
                  <SetupScreen
                    key={session ? "authenticated" : "registered"}
                    account={setupAccount}
                    role={setupRole}
                    accessToken={session?.accessToken}
                    onSignIn={() => setScreen("sign-in")}
                    onSignedOut={async () => {
                      if (session) await clearAccessToken();
                      setSession(undefined);
                      setRegistration(undefined);
                      setScreen("welcome");
                    }}
                  />
                ) : screen === "sign-up" && signupAgeBlocked ? (
                  <SignupAgeNotice onSignIn={() => setScreen("sign-in")} />
                ) : screen === "sign-up" ? (
                  <SignUpScreen
                    onCreated={(account, role) => { setRegistration({ account, role }); setScreen("setup"); }}
                    onAgeBlocked={() => setSignupAgeBlocked(true)}
                    onSwitch={() => setScreen("sign-in")}
                  />
                ) : screen === "sign-in" ? (
                  <SignInScreen
                    initialEmail={registration?.account.email ?? ""}
                    accountCreated={!!registration}
                    onAuthenticated={async (login) => {
                      await storeAccessToken(login.accessToken);
                      setRegistration(undefined);
                      setSession(login);
                    }}
                    onSwitch={() => { setRegistration(undefined); setScreen("sign-up"); }}
                  />
                ) : (
                  <WelcomeScreen
                    loading={checkingSession}
                    sessionCheckFailed={sessionCheckFailed}
                    onRetry={() => {
                      setSessionCheckFailed(false);
                      setCheckingSession(true);
                      setSessionCheck((attempt) => attempt + 1);
                    }}
                    onSignUp={() => setScreen("sign-up")}
                    onSignIn={() => setScreen("sign-in")}
                  />
                )}
              </View>
            </ScreenContainer>
          </ScrollView>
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
