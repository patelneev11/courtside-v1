const { existsSync } = require("node:fs");
const { isAbsolute, join, relative, resolve, sep } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { uiPaths } = require("./ui-paths.cjs");

const config = getDefaultConfig(__dirname);
const sharedSources = resolve(__dirname, "../../packages/ui/src");
function isSharedSource(path) {
  const fromShared = relative(sharedSources, path);
  return fromShared !== ".." && !fromShared.startsWith(".." + sep) && !isAbsolute(fromShared);
}
if (Object.values(uiPaths).some(isSharedSource)) {
  config.watchFolders = [...new Set([...config.watchFolders, sharedSources])];
}
config.resolver.nodeModulesPaths = [
  ...config.resolver.nodeModulesPaths,
  join(__dirname, "node_modules"),
];
config.resolver.resolveRequest = (context, name, platform) => {
  if (isSharedSource(context.originModulePath) && /^\.\.?\//.test(name) && name.endsWith(".js")) {
    const source = resolve(context.originModulePath, "..", name);
    if (isSharedSource(source) && !existsSync(source)) {
      const stem = source.slice(0, -3);
      if ([".ts", ".tsx"].some((extension) => existsSync(stem + extension))) {
        return context.resolveRequest(context, stem, platform);
      }
    }
  }
  return context.resolveRequest(context, uiPaths[name] ?? name, platform);
};

module.exports = config;
