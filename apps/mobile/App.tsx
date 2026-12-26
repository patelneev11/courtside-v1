import { useState } from "react";
import { useColorScheme, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { useFonts, Inter_400Regular, Inter_600SemiBold, Inter_700Bold } from "@expo-google-fonts/inter";
import { StatusBar } from "expo-status-bar";
import { Button, ScreenContainer, Text, ThemeProvider } from "@courtside/ui/native";
import { getTheme, spacing, type ThemeMode } from "@courtside/ui/tokens";
import type { AuthSession } from "./src/api/auth";
import { SignInScreen } from "./src/screens/SignInScreen";
import { SignUpScreen } from "./src/screens/SignUpScreen";
import { WelcomeScreen } from "./src/screens/WelcomeScreen";

export default function App() {
  const systemMode = useColorScheme();
  const [override, setOverride] = useState<ThemeMode>();
  const [screen, setScreen] = useState<"sign-up" | "sign-in">("sign-up");
  const [session, setSession] = useState<AuthSession>();
  const [fontsLoaded, fontError] = useFonts({
    Inter: Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  const mode = override ?? (systemMode === "dark" ? "dark" : "light");
  const nextMode = mode === "light" ? "dark" : "light";

  if (!fontsLoaded && !fontError) return null;

  return (
    <SafeAreaProvider>
      <ThemeProvider mode={mode}>
        <SafeAreaView style={{ flex: 1, backgroundColor: getTheme(mode).background }}>
          <StatusBar style={mode === "dark" ? "light" : "dark"} />
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
            <ScreenContainer>
              <View style={styles.content}>
                <View style={styles.header}>
                  <Text variant="subheading">Courtside</Text>
                  <Button variant="secondary" onPress={() => setOverride(nextMode)}>
                    {nextMode === "dark" ? "Night Session" : "Day Session"}
                  </Button>
                </View>
                {session ? (
                  <WelcomeScreen
                    session={session}
                    onSignedOut={() => {
                      setSession(undefined);
                      setScreen("sign-in");
                    }}
                  />
                ) : screen === "sign-up" ? (
                  <SignUpScreen onAuthenticated={setSession} onSwitch={() => setScreen("sign-in")} />
                ) : (
                  <SignInScreen onAuthenticated={setSession} onSwitch={() => setScreen("sign-up")} />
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
