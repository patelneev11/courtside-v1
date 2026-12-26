import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { AccessibilityInfo, findNodeHandle, Platform, Text } from "react-native";
import { useTheme } from "@courtside/ui/native";
import { typeScale } from "@courtside/ui/tokens";

export function RouteHeading({ children, active = true, focusRef, variant = "display" }: {
  children: ReactNode; active?: boolean; focusRef?: RefObject<Text | null>; variant?: "display" | "subheading";
}) {
  const localRef = useRef<Text>(null);
  const heading = focusRef ?? localRef;
  const theme = useTheme();

  useEffect(() => {
    if (!active) return;
    if (Platform.OS === "web") {
      heading.current?.focus();
    } else {
      const handle = findNodeHandle(heading.current);
      if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
    }
  }, [active, heading]);

  return (
    <Text
      ref={heading}
      accessibilityRole="header"
      {...(Platform.OS === "web" ? { tabIndex: -1 } : { accessible: true })}
      style={{ ...typeScale[variant], fontFamily: "Inter", color: theme.text }}
    >
      {children}
    </Text>
  );
}
