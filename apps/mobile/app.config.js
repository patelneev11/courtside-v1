// Universal Links and App Links need the verified web host, which each environment supplies.
module.exports = ({ config: base }) => {
  // Google returns to a native app through the reversed client ID scheme.
  const google = [process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID, process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID]
    .filter(Boolean).map((id) => `com.googleusercontent.apps.${id.trim().replace(/\.apps\.googleusercontent\.com$/, "")}`);
  const config = google.length ? { ...base, scheme: [base.scheme, ...google] } : base;
  const host = process.env.EXPO_PUBLIC_APP_LINK_HOST;
  if (!host) return config;
  return {
    ...config,
    ios: { ...config.ios, associatedDomains: [`applinks:${host}`] },
    android: {
      ...config.android,
      intentFilters: [{
        action: "VIEW", autoVerify: true, category: ["BROWSABLE", "DEFAULT"],
        data: [{ scheme: "https", host, path: "/sign-in" }, { scheme: "https", host, path: "/sign-up" }, { scheme: "https", host, pathPrefix: "/app" }],
      }],
    },
  };
};
