import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { AccessibilityInfo, findNodeHandle, Platform, Text } from "react-native";
import { useTheme } from "@courtside/ui/native";
import { typeScale } from "@courtside/ui/tokens";

export const RouteFocusContext = createContext(true);

export function RouteHeading({ children }: { children: ReactNode }) {
  const heading = useRef<Text>(null);
  const theme = useTheme();
  const active = useContext(RouteFocusContext);

  useEffect(() => {
    if (!active) return;
    if (Platform.OS === "web") {
      heading.current?.focus();
    } else {
      const handle = findNodeHandle(heading.current);
      if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
    }
  }, [active]);

  return (
    <Text
      ref={heading}
      accessibilityRole="header"
      {...(Platform.OS === "web" ? { tabIndex: -1 } : { accessible: true })}
      style={{ ...typeScale.display, fontFamily: "Inter", color: theme.text }}
    >
      {children}
    </Text>
  );
}
