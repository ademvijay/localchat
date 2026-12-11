// Shared security helpers: real client IP, HTTP security headers (CSP), rate limiting, origin checks and a per-socket abuse guard.

// ---------------------------------------------------------------- real client IP
// Behind a proxy (Render, Cloudflare...) the client can put ANYTHING in X-Forwarded-For, so we must not trust the first entry.
// The proxy appends the address it saw at the END of the list; TRUST_PROXY_HOPS says how many proxies are in front of the app
// (Render alone = 1, Cloudflare + Render = 2). Without a proxy (local runs) the header is ignored completely.
const HOPS = process.env.TRUST_PROXY_HOPS !== undefined
  ? Math.max(0, parseInt(process.env.TRUST_PROXY_HOPS) || 0)
  : (process.env.RENDER ? 1 : 0);
const norm = ip => String(ip || '').replace(/^::ffff:/, '').trim().slice(0, 64);
function clientIp(headers, remote) {
  if (HOPS > 0) {
    const list = String(headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
    if (list.length >= HOPS) return norm(list[list.length - HOPS]);
  }
  return norm(remote);
}
const ipOfReq = req => clientIp(req.headers, req.socket.remoteAddress);
const ipOfSocket = s => clientIp(s.handshake.headers, s.handshake.address);

// ---------------------------------------------------------------- simple in-memory rate limiter
const buckets = new Map();
const rate = (key, max, windowMs) => {          // true = allowed
  const t = Date.now(), a = (buckets.get(key) || []).filter(x => t - x < windowMs);
  if (a.length >= max) { buckets.set(key, a); return false; }
  a.push(t); buckets.set(key, a); return true;
};
setInterval(() => { const t = Date.now(); for (const [k, a] of buckets) if (!a.length || t - a[a.length - 1] > 36e5) buckets.delete(k); }, 6e4).unref();
const limiter = ({ max, windowMs, name = 'http', msg = 'Too many requests. Please slow down.' }) => (req, res, next) =>
  rate(`${name}:${ipOfReq(req)}`, max, windowMs) ? next() : res.set('Retry-After', Math.ceil(windowMs / 1000)).status(429).type('text').send(msg);

// ---------------------------------------------------------------- security headers
const csp = (host, https) => {
  const h = String(host || '').replace(/[^\w.\-:]/g, '');
  return [
    "default-src 'self'",
    "script-src 'self'",                                   // no inline scripts: injected <script> or onclick= cannot run
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data: blob:",                           // data: = UPI QR code, blob: = photos shared in private chat
    "media-src 'self' blob:",
    `connect-src 'self' wss://${h} ws://${h}`,
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ...(https ? ['upgrade-insecure-requests'] : [])
  ].join('; ');
};
const headers = (req, res, next) => {
  const https = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  res.set({
    'Content-Security-Policy': csp(req.headers.host, https),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), serial=()'
  });
  if (https) res.set('Strict-Transport-Security', 'max-age=15552000');   // 180 days; browsers will refuse plain http
  next();
};

// ---------------------------------------------------------------- origin check (blocks other websites from driving the chat or admin)
const extra = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const originOk = (origin, host) => {
  if (!origin) return true;                                // non-browser clients send no Origin
  try { const u = new URL(origin); return u.host.toLowerCase() === String(host || '').toLowerCase() || extra.includes(u.origin.toLowerCase()); }
  catch { return false; }
};
const sameOriginOnly = (req, res, next) =>
  ['GET', 'HEAD', 'OPTIONS'].includes(req.method) || originOk(req.headers.origin, req.headers.host) ? next() : res.status(403).send('Cross-site request blocked.');

// ---------------------------------------------------------------- per-socket abuse guard (token bucket)
const CAP = 60, REFILL = 8;                                // burst of 60 events, then 8 per second
const COST = { typing: 0.4, signal: 0.25, file: 5, report: 5, 'pm-request': 3, join: 3 };   // ICE candidates arrive in bursts, so they are cheap
function guard(socket, onAbuse) {
  let tokens = CAP, last = Date.now(), strikes = 0;
  socket.use(([ev], next) => {
    const now = Date.now(); tokens = Math.min(CAP, tokens + (now - last) * REFILL / 1000); last = now;
    const cost = COST[ev] ?? 1;
    if (tokens < cost) { if (++strikes >= 25) { onAbuse(); socket.disconnect(true); } return; }   // drop the event
    if (tokens >= CAP) strikes = 0;
    tokens -= cost; next();
  });
}

// ---------------------------------------------------------------- password policy for the admin login
const weakPassword = p => !p || p.length < 12 || /^(password|admin|12345678|qwerty)/i.test(p);

module.exports = { clientIp, ipOfReq, ipOfSocket, rate, limiter, headers, originOk, sameOriginOnly, guard, weakPassword, HOPS };
