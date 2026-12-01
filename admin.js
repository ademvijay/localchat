// Super-admin API + page, protected by HTTP Basic auth (ADMIN_USER / ADMIN_PASS environment variables).
const express = require('express');
const crypto = require('crypto');
const path = require('path');

module.exports = ({ io, users, bans, q, log, kick }) => {
  const r = express.Router();
  const U = process.env.ADMIN_USER, P = process.env.ADMIN_PASS;
  const fails = new Map(), seen = new Map();
  const same = (a, b) => crypto.timingSafeEqual(
    crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
  const lim = (v, d = 200) => Math.min(parseInt(v) || d, 1000);

  r.use((req, res, next) => {
    if (!U || !P) return res.status(503).send('Admin is disabled. Set ADMIN_USER and ADMIN_PASS environment variables.');
    const ip = (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    const f = fails.get(ip) || { n: 0, t: Date.now() };
    if (Date.now() - f.t > 15 * 60e3) { f.n = 0; f.t = Date.now(); }
    if (f.n >= 5) return res.status(429).send('Too many failed attempts. Try again in 15 minutes.');
    const h = req.headers.authorization || '';
    const dec = Buffer.from(h.split(' ')[1] || '', 'base64').toString(), i = dec.indexOf(':');
    if (h.startsWith('Basic ') && i > -1 && same(dec.slice(0, i), U) && same(dec.slice(i + 1), P)) {
      fails.delete(ip);
      if (Date.now() - (seen.get(ip) || 0) > 30 * 60e3) log('admin_login', 'admin', ip);
      seen.set(ip, Date.now());
      return next();
    }
    f.n++; fails.set(ip, f);
    if (h) log('admin_login_failed', 'admin', ip);
    res.set('WWW-Authenticate', 'Basic realm="LocalChat admin"').status(401).send('Login required');
  });
  r.use(express.json({ limit: '10kb' }));

  r.get('/', (_, res) => res.sendFile(path.join(__dirname, 'private', 'admin.html')));

  r.get('/api/live', (_, res) => res.json([...users].map(([id, u]) =>
    ({ id, nick: u.nick, room: u.room, age: u.age, gender: u.gender, ip: u.ip, since: u.at }))));
  r.get('/api/sessions', async (req, res) => {
    const s = String(req.query.q || '').toLowerCase().trim();
    res.json(s ? await q('SELECT * FROM sessions WHERE LOWER(nick) LIKE $1 OR ip LIKE $1 ORDER BY id DESC LIMIT $2', [`%${s}%`, lim(req.query.limit)])
               : await q('SELECT * FROM sessions ORDER BY id DESC LIMIT $1', [lim(req.query.limit)]));
  });
  r.get('/api/logs', async (req, res) => {
    const t = String(req.query.type || '');
    res.json(t ? await q('SELECT * FROM logs WHERE type = $1 ORDER BY id DESC LIMIT $2', [t, lim(req.query.limit)])
               : await q('SELECT * FROM logs ORDER BY id DESC LIMIT $1', [lim(req.query.limit)]));
  });
  r.get('/api/reports', async (_, res) => res.json(await q('SELECT * FROM reports ORDER BY id DESC LIMIT 500')));
  r.get('/api/bans', async (_, res) => res.json(await q('SELECT * FROM bans ORDER BY at DESC')));

  r.get('/api/export.csv', async (_, res) => {
    const rows = await q('SELECT * FROM sessions ORDER BY id DESC LIMIT 50000');
    const cols = ['id', 'nick', 'age', 'gender', 'ip', 'ua', 'room', 'login_at', 'logout_at'];
    const esc = v => { let s = v instanceof Date ? v.toISOString() : String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    log('export', 'admin', 'sessions.csv');
    res.type('text/csv').set('Content-Disposition', 'attachment; filename=sessions.csv')
       .send([cols.join(','), ...rows.map(x => cols.map(c => esc(x[c])).join(','))].join('\n'));
  });

  r.post('/api/kick', (req, res) => {
    const u = users.get(req.body.id);
    if (!u) return res.status(404).json({ error: 'User is no longer online.' });
    log('kick', 'admin', `${u.nick} (${u.ip})`); kick(req.body.id, 'You were removed by a moderator.');
    res.json({ ok: true });
  });

  r.post('/api/ban', async (req, res) => {
    const u = users.get(req.body.id), ip = u ? u.ip : String(req.body.ip || '').trim();
    if (!ip) return res.status(400).json({ error: 'No IP address available.' });
    const reason = String(req.body.reason || '').slice(0, 200);
    bans.add(ip);
    await q('DELETE FROM bans WHERE ip = $1', [ip]);
    await q('INSERT INTO bans (ip, reason, at) VALUES ($1,$2,$3)', [ip, reason, new Date().toISOString()]);
    for (const [id, x] of users) if (x.ip === ip) kick(id, 'You have been banned from this site.');
    log('ban', 'admin', `${ip} ${reason}`);
    res.json({ ok: true });
  });

  r.post('/api/unban', async (req, res) => {
    const ip = String(req.body.ip || '');
    bans.delete(ip); await q('DELETE FROM bans WHERE ip = $1', [ip]); log('unban', 'admin', ip);
    res.json({ ok: true });
  });

  r.post('/api/report-status', async (req, res) => {
    await q('UPDATE reports SET status = $1 WHERE id = $2', [req.body.status === 'resolved' ? 'resolved' : 'open', parseInt(req.body.id)]);
    log('report_status', 'admin', `#${req.body.id} ${req.body.status}`);
    res.json({ ok: true });
  });

  r.post('/api/broadcast', (req, res) => {
    const text = String(req.body.text || '').trim().slice(0, 300);
    if (!text) return res.status(400).json({ error: 'Message is empty.' });
    io.emit('announce', text); log('broadcast', 'admin', text);
    res.json({ ok: true });
  });
  return r;
};
