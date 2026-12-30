import { Platform } from "react-native";

// Set when the server couldn't be told to end a cookie session that the person asked to leave.
const logoutKey = "courtside.logout-pending";
// Only used when storage refuses the marker: otherwise another tab's fresh sign-in must be able to clear it.
let unsaved = false;

export function setLogoutPending(pending: boolean) {
  unsaved = false;
  try {
    if (pending) window.localStorage.setItem(logoutKey, "1");
    else window.localStorage.removeItem(logoutKey);
  } catch {
    unsaved = pending; // remembered until reload
  }
}

export function logoutPending() {
  if (Platform.OS !== "web") return false;
  try { return unsaved || !!window.localStorage.getItem(logoutKey); } catch { return unsaved; }
}
