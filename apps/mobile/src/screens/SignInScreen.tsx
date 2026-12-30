import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Image, Platform, Pressable, Text, View, type TextInput, type ViewStyle } from "react-native";
import { Alert, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import { signIn, type BearerLogin } from "../api/auth";
import emblem from "../../assets/marketing/emblem-ink.png";
import googleMark from "../../assets/marketing/google-g.png";
import { brandColors, inter, serif } from "../design/brand";
import { isDark } from "../design/glass";
import { Reveal, useReducedMotion } from "../design/motion";
import { AuthInput } from "./AuthInput";
import { CourtScene, type CourtHandle } from "./CourtScene";
import { useGoogleSignIn } from "./GoogleSignIn";
import { RouteHeading } from "./RouteHeading";
import { emailError, passwordError, useAuthForm } from "./auth-form";

type Props = {
  initialEmail: string;
  onAgeBlocked: () => void;
  ageBlocked?: boolean;
  accountCreated: boolean;
  sessionExpired?: boolean;
  onAuthenticated: (login: BearerLogin) => Promise<void>;
  onSwitch: () => void;
};

const gradient = (css: string) => (Platform.OS === "web" ? { backgroundImage: css } : { experimental_backgroundImage: css }) as ViewStyle;
const native = Platform.OS !== "web";

function Hero({ resting, still, busy, scene }: { resting: boolean; still: boolean; busy: boolean; scene: React.Ref<CourtHandle> }) {
  const drift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    drift.setValue(0);
    if (still) return;
    const to = (toValue: number) => Animated.timing(drift, { toValue, duration: 14000, easing: Easing.inOut(Easing.ease), useNativeDriver: native });
    const loop = Animated.loop(Animated.sequence([to(1), to(0)]));
    loop.start();
    return () => loop.stop();
  }, [still, drift]);
  return (
    <View accessibilityLabel="Courtside" style={[{ height: 256, overflow: "hidden", paddingTop: 20, paddingHorizontal: 24, backgroundColor: "#1B4332" },
      gradient("radial-gradient(ellipse at 85% 10%, rgba(224, 109, 68, 0.55), rgba(224, 109, 68, 0) 60%), linear-gradient(160deg, #245943 0%, #1B4332 45%, #0F261C 100%)")]}>
      <Animated.View pointerEvents="none" style={[{ position: "absolute", top: -76, bottom: -76, left: -117, right: -117,
        transform: [{ translateX: drift.interpolate({ inputRange: [0, 1], outputRange: [0, 87] }) },
          { translateY: drift.interpolate({ inputRange: [0, 1], outputRange: [0, -41] }) }] },
        gradient("radial-gradient(ellipse at 30% 70%, rgba(200, 90, 50, 0.38), rgba(200, 90, 50, 0) 35%)")]} />
      <Text style={[inter(700), { color: "#F4F4F2", fontSize: 12, lineHeight: 16, letterSpacing: 1.2, textTransform: "uppercase", marginBottom: 6 }]}>
        Courts · Lessons · Classes
      </Text>
      <Text style={[inter(800), { color: "#F4F4F2", fontSize: 30, lineHeight: 34, letterSpacing: -0.9 }]}>Your court is waiting.</Text>
      <View style={{ flex: 1, marginHorizontal: -24 }}><CourtScene ref={scene} resting={resting} still={still} busy={busy} /></View>
    </View>
  );
}

export function SignInScreen({ initialEmail, accountCreated, sessionExpired, onAuthenticated, onAgeBlocked, ageBlocked = false, onSwitch }: Props) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [toggleFocused, setToggleFocused] = useState(false);
  const [shown, setShown] = useState(false);
  const theme = useTheme();
  const colors = brandColors(isDark(theme.background) ? "dark" : "light");
  const still = useReducedMotion();
  const pop = useRef(new Animated.Value(0)).current;
  const scene = useRef<CourtHandle>(null);
  const emailInput = useRef<TextInput>(null);
  const passwordInput = useRef<TextInput>(null);
  const google = useGoogleSignIn(onAuthenticated, onAgeBlocked, ageBlocked);
  const { loading, error, fields, editField, submit } = useAuthForm((field) => {
    (field === "password" ? passwordInput : emailInput).current?.focus();
  });
  const busy = loading || google.busy;

  function enterAccount() {
    if (!still) {
      pop.setValue(0);
      Animated.timing(pop, { toValue: 1, duration: 360, easing: Easing.linear, useNativeDriver: native }).start();
    }
    void submit(
      { email: emailError(email, "login"), password: passwordError(password, "login") },
      async () => {
        const login = await signIn({ email: email.trim(), password });
        await scene.current?.serve();
        await onAuthenticated(login);
      },
      () => setPassword(""),
    );
  }

  const field = isDark(theme.background) ? "#111315" : "#FFFFFF";
  return (
    <View>
      <Hero scene={scene} still={still} busy={busy} resting={!busy && !shown && (inputFocused || toggleFocused)} />
      <View style={{ width: "100%", maxWidth: 420, alignSelf: "center", paddingTop: 16, paddingHorizontal: 20, paddingBottom: 32 }}>
        <Reveal>
          <View accessible accessibilityRole="image" accessibilityLabel="Courtside" style={{ flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 14 }}>
            <View style={{ width: 52, height: 52, borderRadius: 12, alignItems: "center", justifyContent: "center",
              backgroundColor: isDark(theme.background) ? "#F9F9F7" : "transparent" }}>
              <Image source={emblem} style={{ width: 42, height: 40.6 }} />
            </View>
            <Text style={[serif, { fontSize: 32, color: isDark(theme.background) ? colors.ink : colors.pine }]}>courtside</Text>
          </View>
          {google.registration ?? <>
            <RouteHeading style={{ fontSize: 32, lineHeight: 38, marginBottom: 8 }}>Sign in</RouteHeading>
            <Text style={[inter(), { fontSize: 16, lineHeight: 24, color: colors.sub, marginBottom: 24 }]}>Sign in to your Courtside account.</Text>
            {sessionExpired && <Alert variant="info">Sign in again to continue.</Alert>}
            {error ? <Alert variant="error">{error}</Alert> : accountCreated && (
              <Alert variant="success">Account created. Sign in to continue.</Alert>
            )}
            {!ageBlocked && (
              <Pressable accessibilityRole="button" accessibilityLabel="Continue with Google" accessibilityState={{ disabled: busy, busy: google.busy }}
                disabled={busy} onPress={google.start}
                style={({ pressed }) => ({ minHeight: 52, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: field,
                  flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12, transform: [{ scale: pressed ? 0.985 : 1 }] })}>
                <Image source={googleMark} style={{ width: 20, height: 20 }} />
                <Text style={[inter(600), { fontSize: 16, lineHeight: 24, color: colors.ink }]}>{google.busy ? "Connecting to Google…" : "Continue with Google"}</Text>
              </Pressable>
            )}
            {google.notice && <View style={{ marginTop: spacing.sm }}><Alert variant="info">{google.notice}</Alert></View>}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginVertical: 20 }}>
              <View style={{ flex: 1, height: 1, backgroundColor: colors.border, opacity: 0.4 }} />
              <Text style={[inter(), { fontSize: 13, color: colors.sub }]}>or</Text>
              <View style={{ flex: 1, height: 1, backgroundColor: colors.border, opacity: 0.4 }} />
            </View>
            <View style={{ gap: spacing.md }}>
              <AuthInput
                inline ref={emailInput} label="Email" type="email" required disabled={loading}
                autoComplete="email" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordInput.current?.focus()}
                value={email} error={fields.email} onChangeText={(value) => { setEmail(value); editField("email", emailError(value, "login")); }}
              />
              <AuthInput
                inline ref={passwordInput} label="Password" type="password" required disabled={loading}
                onFocus={() => setInputFocused(true)} onBlur={() => setInputFocused(false)} onToggleFocus={setToggleFocused}
                // Hiding counts as using the password, so the player stays seated until focus leaves it.
                onPasswordVisibilityChange={(visible) => { setShown(visible); if (!visible) passwordInput.current?.focus(); }}
                autoComplete="current-password" returnKeyType="done" submitBehavior="submit" onSubmitEditing={enterAccount}
                value={password} error={fields.password} onChangeText={(value) => { setPassword(value); editField("password", passwordError(value, "login")); }}
              />
              <View style={{ marginTop: spacing.sm }}>
                <Animated.View style={{ transform: [{ scale: pop.interpolate({ inputRange: [0, 0.3, 0.65, 1], outputRange: [1, 0.92, 1.05, 1] }) }] }}>
                  <Pressable accessibilityRole="button" accessibilityLabel={loading ? "Signing in" : "Ace it"}
                    accessibilityState={{ disabled: busy, busy: loading }} disabled={busy} onPress={enterAccount}
                    style={({ pressed }) => [{ minHeight: 52, borderRadius: 8, alignItems: "center", justifyContent: "center",
                      backgroundColor: colors.clay, transform: [{ scale: pressed ? 0.985 : 1 }] },
                      gradient(`linear-gradient(100deg, ${colors.clay}, #E8855A 50%, ${colors.clay})`)]}>
                    <Text style={[inter(800), { fontSize: 18, color: colors.onClay }]}>{loading ? "Serving…" : "Ace it"}</Text>
                  </Pressable>
                </Animated.View>
                <Animated.View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, borderWidth: 3,
                  borderRadius: 8, borderColor: colors.clay, opacity: pop.interpolate({ inputRange: [0, 0.01, 1], outputRange: [0, 1, 0] }),
                  transform: [{ scaleX: pop.interpolate({ inputRange: [0, 1], outputRange: [1, 1.07] }) },
                    { scaleY: pop.interpolate({ inputRange: [0, 1], outputRange: [1, 1.46] }) }] }} />
              </View>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="New to Courtside? Create account" disabled={busy} onPress={onSwitch}
              style={{ minHeight: minTouchTarget, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, marginTop: 16 }}>
              <Text style={[inter(), { fontSize: 16, color: colors.ink }]}>New to Courtside?</Text>
              <Text style={[inter(600), { fontSize: 16, color: colors.ink, textDecorationLine: "underline" }]}>Create account</Text>
            </Pressable>
          </>}
        </Reveal>
      </View>
    </View>
  );
}
