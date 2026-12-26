import { useEffect } from "react";
import { AccessibilityInfo, Platform } from "react-native";

export function useStatusAnnouncement(message?: string) {
  useEffect(() => {
    if (Platform.OS === "ios" && message) AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
}
