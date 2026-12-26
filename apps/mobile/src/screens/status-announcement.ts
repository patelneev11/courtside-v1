import { useEffect } from "react";
import { AccessibilityInfo, Platform } from "react-native";

export function useStatusAnnouncement(message?: string, revision?: number) {
  useEffect(() => {
    if (message && (Platform.OS === "ios" || (Platform.OS === "android" && revision !== undefined))) {
      AccessibilityInfo.announceForAccessibility(message);
    }
  }, [message, revision]);
}
