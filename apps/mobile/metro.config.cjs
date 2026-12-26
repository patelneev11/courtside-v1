const { dirname } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { uiPaths } = require("./ui-paths.cjs");

const config = getDefaultConfig(__dirname);
config.watchFolders = [...new Set([...config.watchFolders, ...Object.values(uiPaths).map(dirname)])];
config.resolver.nodeModulesPaths = [
  ...config.resolver.nodeModulesPaths,
  require("node:path").join(__dirname, "node_modules"),
];
config.resolver.resolveRequest = (context, name, platform) =>
  context.resolveRequest(context, uiPaths[name] ?? name, platform);

module.exports = config;
