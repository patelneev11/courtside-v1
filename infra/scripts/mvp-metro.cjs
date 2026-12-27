const { request } = require('node:http');
const config = require('../../apps/mobile/metro.config.cjs');
const host = '127.0.0.1:8081';
const origin = `http://${host}`;

config.server.enhanceMiddleware = (middleware) => (req, res, next) => {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
      || ![host, 'localhost:8081'].includes(req.headers.host)) {
    res.writeHead(403).end();
    return;
  }
  if (!req.url?.startsWith('/api/v1/')) {
    if (req.headers.host === 'localhost:8081' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) {
        res.writeHead(403).end();
        return;
      }
      res.writeHead(302, { Location: `${origin}${req.url}` }).end();
      return;
    }
    return middleware(req, res, next);
  }
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) {
    res.writeHead(403).end();
    return;
  }

  // Expo web uses the native bearer-token API, never the web app's cookies.
  const headers = { ...req.headers };
  delete headers.cookie;
  delete headers.origin;
  const upstream = request({
    hostname: '127.0.0.1', port: 3001, path: req.url, method: req.method, headers,
  }, (response) => {
    delete response.headers['set-cookie'];
    res.writeHead(response.statusCode, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
};

module.exports = config;
