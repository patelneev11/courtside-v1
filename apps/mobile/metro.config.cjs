const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const resolveRequest = config.resolver.resolveRequest;
const reactModules = new Set(["react", "react/jsx-runtime", "react/jsx-dev-runtime"]);
config.resolver.resolveRequest = (context, name, platform) => {
  const resolve = resolveRequest ?? context.resolveRequest;
  return resolve(context, reactModules.has(name) ? require.resolve(name) : name, platform);
};

module.exports = config;
