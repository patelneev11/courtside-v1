// Universal Links and App Links need the verified web host, which each environment supplies.
module.exports = ({ config: base }) => {
  // Release builds fail here rather than ship pointing at localhost or plain HTTP.
  if (["preview", "production"].includes(process.env.EAS_BUILD_PROFILE) && !/^https:\/\//i.test(process.env.EXPO_PUBLIC_API_URL ?? "")) {
    throw new Error("Set EXPO_PUBLIC_API_URL to the HTTPS API URL in this EAS environment.");
  }
  if (["preview", "production"].includes(process.env.EAS_BUILD_PROFILE) && !process.env.EXPO_PUBLIC_TERMS_VERSION?.trim()) {
    throw new Error("Set EXPO_PUBLIC_TERMS_VERSION to the published Terms version in this EAS environment.");
  }
  const host = process.env.EXPO_PUBLIC_APP_LINK_HOST;
  if (!host) return base;
  return {
    ...base,
    ios: { ...base.ios, associatedDomains: [`applinks:${host}`] },
    android: {
      ...base.android,
      intentFilters: [{
        action: "VIEW", autoVerify: true, category: ["BROWSABLE", "DEFAULT"],
        data: [{ scheme: "https", host, path: "/sign-in" }, { scheme: "https", host, path: "/sign-up" }, { scheme: "https", host, pathPrefix: "/app" }],
      }],
    },
  };
};
