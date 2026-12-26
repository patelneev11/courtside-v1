import { useEffect, useState } from "react";
import { useColorScheme, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { useFonts, Inter_400Regular, Inter_600SemiBold, Inter_700Bold } from "@expo-google-fonts/inter";
import { StatusBar } from "expo-status-bar";
import { Button, ScreenContainer, Text, ThemeProvider } from "@courtside/ui/native";
import { getTheme, spacing, type ThemeMode } from "@courtside/ui/tokens";
import { ApiError, getSession, type BearerLogin } from "./src/api/auth";
import { clearAccessToken, readAccessToken, storeAccessToken } from "./src/api/session-storage";
import { SignInScreen } from "./src/screens/SignInScreen";
import { SignUpScreen } from "./src/screens/SignUpScreen";
import { AccountScreen, WelcomeScreen } from "./src/screens/WelcomeScreen";

export default function App() {
  const systemMode = useColorScheme();
  const [override, setOverride] = useState<ThemeMode>();
  const [screen, setScreen] = useState<"welcome" | "sign-up" | "sign-in">("welcome");
  const [session, setSession] = useState<BearerLogin>();
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionCheckFailed, setSessionCheckFailed] = useState(false);
  const [sessionCheck, setSessionCheck] = useState(0);
  const [createdEmail, setCreatedEmail] = useState("");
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
                {session ? (
                  <AccountScreen
                    login={session}
                    onSignedOut={async () => {
                      await clearAccessToken();
                      setSession(undefined);
                      setCreatedEmail("");
                      setScreen("welcome");
                    }}
                  />
                ) : screen === "sign-up" ? (
                  <SignUpScreen
                    onCreated={(email) => { setCreatedEmail(email); setScreen("sign-in"); }}
                    onSwitch={() => setScreen("sign-in")}
                  />
                ) : screen === "sign-in" ? (
                  <SignInScreen
                    initialEmail={createdEmail}
                    accountCreated={!!createdEmail}
                    onAuthenticated={async (login) => {
                      await storeAccessToken(login.accessToken);
                      setSession(login);
                    }}
                    onSwitch={() => { setCreatedEmail(""); setScreen("sign-up"); }}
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
