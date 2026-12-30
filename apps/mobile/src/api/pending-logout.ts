import { Platform } from "react-native";

// Set when the server couldn't be told to end a cookie session that the person asked to leave.
const logoutKey = "courtside.logout-pending";
let logoutOwed = false;

export function setLogoutPending(pending: boolean) {
  logoutOwed = pending;
  try {
    if (pending) window.localStorage.setItem(logoutKey, "1");
    else window.localStorage.removeItem(logoutKey);
  } catch { /* storage blocked: remembered until reload */ }
}

export function logoutPending() {
  if (Platform.OS !== "web") return false;
  try { return logoutOwed || !!window.localStorage.getItem(logoutKey); } catch { return logoutOwed; }
}
