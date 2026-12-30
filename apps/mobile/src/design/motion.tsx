import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Platform, Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { useTheme } from "@courtside/ui/native";
import { radii, spacing } from "@courtside/ui/tokens";

const native = Platform.OS !== "web";
const webQuery = (query: string) => Platform.OS === "web" && typeof window !== "undefined" ? window.matchMedia?.(query) : undefined;

/** What the OS last answered. Native can only be asked asynchronously. */
const answered: Record<string, boolean> = {};

/** Native counts a setting as on until the OS answers, so nothing moves before the preference is known. */
function useSystemSetting(query: string, read: "isReduceMotionEnabled" | "isReduceTransparencyEnabled",
  event: "reduceMotionChanged" | "reduceTransparencyChanged") {
  const [on, setOn] = useState(() => Platform.OS === "web" ? webQuery(query)?.matches ?? false : answered[read] ?? true);
  useEffect(() => {
    if (Platform.OS === "web") {
      const media = webQuery(query);
      const change = () => setOn(!!media?.matches);
      media?.addEventListener?.("change", change);
      return () => media?.removeEventListener?.("change", change);
    }
    const answer = (value: boolean) => {
      answered[read] = value;
      setOn(value);
    };
    void AccessibilityInfo[read]?.()?.then(answer);
    const subscription = AccessibilityInfo.addEventListener?.(event, answer);
    return () => subscription?.remove();
  }, [query, read, event]);
  return on;
}

export const useReducedMotion = () =>
  useSystemSetting("(prefers-reduced-motion: reduce)", "isReduceMotionEnabled", "reduceMotionChanged");
export const useReducedTransparency = () =>
  useSystemSetting("(prefers-reduced-transparency: reduce)", "isReduceTransparencyEnabled", "reduceTransparencyChanged");

/** Rises into place on mount and again whenever `trigger` changes: list stagger and metric pop-in. */
export function Reveal({ children, delay = 0, trigger }: { children: ReactNode; delay?: number; trigger?: string | number }) {
  const still = useReducedMotion();
  const progress = useRef(new Animated.Value(still ? 1 : 0)).current;
  useEffect(() => {
    if (still) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const animation = Animated.spring(progress, { toValue: 1, delay, speed: 16, bounciness: 6, useNativeDriver: native });
    animation.start();
    return () => animation.stop();
  }, [still, delay, trigger, progress]);
  return <Animated.View style={{ opacity: progress,
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }}>{children}</Animated.View>;
}

/** A panel that lifts and outlines itself while touched or hovered. Reduced motion keeps only the outline. */
export function Widget({ children, style, highlight }: { children: ReactNode; style?: StyleProp<ViewStyle>; highlight: string }) {
  const still = useReducedMotion();
  const [active, setActive] = useState(false);
  const lift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) {
      lift.setValue(0);
      return;
    }
    const animation = Animated.spring(lift, { toValue: active ? 1 : 0, stiffness: 240, damping: 22, mass: 1, useNativeDriver: native });
    animation.start();
    return () => animation.stop();
  }, [active, still, lift]);
  const on = () => setActive(true);
  const off = () => setActive(false);
  return (
    <Animated.View onTouchStart={on} onTouchEnd={off} onTouchCancel={off} onPointerEnter={on} onPointerLeave={off}
      style={[{ borderWidth: 1, borderColor: "transparent" }, style, active && { borderColor: highlight, boxShadow: "0 10px 23px rgba(27, 67, 50, 0.23)" },
        { transform: [{ translateY: lift.interpolate({ inputRange: [0, 1], outputRange: [0, -3] }) }] }]}>
      {children}
    </Animated.View>
  );
}

/** Placeholder rows while real data loads. */
export function Shimmer({ label, rows = 3 }: { label: string; rows?: number }) {
  const theme = useTheme();
  const still = useReducedMotion();
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (still) return;
    const step = (toValue: number) => Animated.timing(pulse, { toValue, duration: 700, useNativeDriver: native });
    const loop = Animated.loop(Animated.sequence([step(0.45), step(1)]));
    loop.start();
    return () => loop.stop();
  }, [still, pulse]);
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={{ gap: spacing.sm }}>
      {Array.from({ length: rows }, (_, row) => <Animated.View key={row} style={{ height: 56, borderRadius: radii.card,
        backgroundColor: theme.surface, opacity: pulse }} />)}
    </View>
  );
}

/** A small 3D tilt while the surface is held. */
export function Tilt({ children, label, onPress }: { children: ReactNode; label: string; onPress: () => void }) {
  const still = useReducedMotion();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => pressed && !still && { transform: [{ perspective: 800 }, { rotateX: "5deg" }, { scale: 0.98 }] }}>
      {children}
    </Pressable>
  );
}
