const http = require("node:http");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const resolveRequest = config.resolver.resolveRequest;
const reactModules = new Set(["react", "react/jsx-runtime", "react/jsx-dev-runtime"]);
config.resolver.resolveRequest = (context, name, platform) => {
  const resolve = resolveRequest ?? context.resolveRequest;
  return resolve(context, reactModules.has(name) ? require.resolve(name) : name, platform);
};

const enhanceMiddleware = config.server.enhanceMiddleware;
config.server.enhanceMiddleware = (middleware, server) => {
  const next = enhanceMiddleware?.(middleware, server) ?? middleware;
  return (req, res, callback) => {
    if (!req.url.startsWith("/api/v1/")) return next(req, res, callback);
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress) ||
        !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "")) {
      res.writeHead(403).end();
      return;
    }

    const upstream = http.request({
      hostname: "127.0.0.1", port: 3001, method: req.method, path: req.url, headers: req.headers,
    }, (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502, { "Content-Type": "application/json" }).end(JSON.stringify({
        error: { code: "NETWORK_ERROR", message: "Couldn't reach the local Courtside API on port 3001." },
      }));
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  };
};

module.exports = config;
