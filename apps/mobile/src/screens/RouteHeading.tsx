import { createContext, useContext, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { AccessibilityInfo, findNodeHandle, Platform, Text, type StyleProp, type TextStyle } from "react-native";
import { useTheme } from "@courtside/ui/native";
import { typeScale } from "@courtside/ui/tokens";

export const RouteFocusContext = createContext(true);
/** True while the current tab was reached with arrow keys, so focus should stay in the tablist. */
export const ArrowNavigationContext = createContext({ current: false });

export function RouteHeading({ children, active = true, focusRef, variant = "display", focusOnWeb = true, style }: {
  children: ReactNode; active?: boolean; focusRef?: RefObject<Text | null>; variant?: "display" | "subheading";
  focusOnWeb?: boolean; style?: StyleProp<TextStyle>;
}) {
  const localRef = useRef<Text>(null);
  const heading = focusRef ?? localRef;
  const theme = useTheme();
  const tabActive = useContext(RouteFocusContext);
  const arrowed = useContext(ArrowNavigationContext);

  useEffect(() => {
    if (!active || !tabActive) return;
    if (Platform.OS === "web") {
      if (!focusOnWeb || (arrowed.current && document.activeElement?.closest('[role="tablist"]'))) return;
      heading.current?.focus();
    } else {
      const handle = findNodeHandle(heading.current);
      if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
    }
  }, [active, tabActive, arrowed, heading, focusOnWeb]);

  return (
    <Text
      ref={heading}
      accessibilityRole="header"
      {...(Platform.OS === "web" ? { tabIndex: -1 } : { accessible: true })}
      style={[{ ...typeScale[variant], fontFamily: "Inter", color: theme.text }, style]}
    >
      {children}
    </Text>
  );
}
