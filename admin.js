// Super-admin API + page, protected by HTTP Basic auth (ADMIN_USER / ADMIN_PASS environment variables).
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const sec = require('./security');
const BUILD = 'v6 · Jobs alerts';   // shown in the admin header: if you do not see this label, an older copy is running

module.exports = ({ io, users, bans, q, log, kick, market, jobs }) => {
  const r = express.Router();
  const U = process.env.ADMIN_USER, P = process.env.ADMIN_PASS;
  const weak = !!P && sec.weakPassword(P);
  const ALLOW = (process.env.ADMIN_ALLOWED_IPS || '').split(',').map(x => x.trim()).filter(Boolean);   // e.g. your office/home IP; leave empty to allow any
  if (weak) console.warn('SECURITY: ADMIN_PASS is too weak (needs 12+ characters, not a common word). The admin page is DISABLED until you set a stronger one.');
  const fails = new Map(), seen = new Map();
  const same = (a, b) => crypto.timingSafeEqual(
    crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
  const lim = (v, d = 200) => Math.min(parseInt(v) || d, 1000);

  r.use((req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }); next(); });
  r.use(sec.sameOriginOnly);   // other websites cannot make your logged-in browser change anything
  r.use((req, res, next) => {
    if (!U || !P) return res.status(503).send('Admin is disabled. Set ADMIN_USER and ADMIN_PASS environment variables.');
    if (weak) return res.status(503).send('Admin is disabled: ADMIN_PASS is too weak. Use at least 12 characters (a random passphrase is best).');
    const ip = sec.ipOfReq(req);   // not X-Forwarded-For directly: clients can forge it to dodge the lockout
    if (ALLOW.length && !ALLOW.includes(ip)) return res.status(403).send('Not allowed from this network.');   // optional ADMIN_ALLOWED_IPS list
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
  r.get('/app.js', (_, res) => res.sendFile(path.join(__dirname, 'private', 'admin-app.js')));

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

  // Build label (so you can tell which version is live) and the number of items waiting for you in each tab (shown as badges).
  r.get('/api/version', (_, res) => res.json({ build: BUILD }));
  r.get('/api/counts', async (_, res) => {
    const n = async sql => Number(((await q(sql))[0] || {}).n) || 0;
    const [sellers, listings, orders, enquiries, trips, reports, resumes, recruiters, openings, jobleads] = await Promise.all([
      n("SELECT COUNT(*) AS n FROM posters WHERE status = 'pending'"), n("SELECT COUNT(*) AS n FROM listings WHERE status = 'pending'"), n("SELECT COUNT(*) AS n FROM orders WHERE status = 'payment_submitted'"),
      n("SELECT COUNT(*) AS n FROM enquiries WHERE status = 'new'"), n("SELECT COUNT(*) AS n FROM trips WHERE status = 'new'"), n("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'"),
      n("SELECT COUNT(*) AS n FROM resumes WHERE status = 'pending'"), n("SELECT COUNT(*) AS n FROM recruiters WHERE status = 'pending'"), n("SELECT COUNT(*) AS n FROM jobs WHERE status = 'pending'"),
      n("SELECT COUNT(*) AS n FROM job_leads WHERE status = 'accepted' OR (kind = 'apply' AND status = 'new')")]);
    res.json({ sellers, listings, orders, enquiries, trips, reports, resumes, recruiters, openings, jobleads });
  });

  // ---------------- marketplace / real estate / travel ----------------
  const num = v => parseInt(v);
  const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);

  r.get('/api/posters', async (_, res) => res.json(await q('SELECT id, at, name, phone, city, upi, ip, status FROM posters ORDER BY id DESC LIMIT 500')));
  r.post('/api/poster-status', async (req, res) => {
    const st = ['approved', 'rejected', 'suspended', 'pending'].includes(req.body.status) ? req.body.status : null;
    if (!st) return res.status(400).json({ error: 'Invalid status.' });
    await q('UPDATE posters SET status = $1 WHERE id = $2', [st, num(req.body.id)]);
    log('poster_' + st, 'admin', '#' + num(req.body.id));
    res.json({ ok: true });
  });

  r.get('/api/listings', async (_, res) => {
    const rows = await q('SELECT l.id, l.at, l.kind, l.title, l.descr, l.price, l.city, l.category, l.meta, l.status, l.poster_id, po.name AS poster FROM listings l LEFT JOIN posters po ON po.id = l.poster_id ORDER BY l.id DESC LIMIT 300');
    const media = await q('SELECT id, listing_id, mime FROM media WHERE listing_id IS NOT NULL ORDER BY at');
    res.json(rows.map(l => ({ ...l, media: media.filter(m => m.listing_id === l.id).map(m => ({ id: m.id, mime: m.mime })) })));
  });
  r.post('/api/listing-status', async (req, res) => {
    const st = ['active', 'pending', 'removed'].includes(req.body.status) ? req.body.status : null;
    if (!st) return res.status(400).json({ error: 'Invalid status.' });
    await q('UPDATE listings SET status = $1 WHERE id = $2', [st, num(req.body.id)]);
    log('listing_' + st, 'admin', '#' + num(req.body.id));
    res.json({ ok: true });
  });

  r.get('/api/orders', async (_, res) => res.json((await q(
    `SELECT o.id, o.at, o.ref, o.buyer_nick, o.amount, o.fee, o.utr, o.status, o.payout_ref, o.note, l.title, po.name AS seller, po.upi AS seller_upi, po.phone AS seller_phone
     FROM orders o LEFT JOIN listings l ON l.id = o.listing_id LEFT JOIN posters po ON po.id = o.poster_id ORDER BY o.id DESC LIMIT 300`))
    .map(o => ({ ...o, payout: o.amount - o.fee }))));
  r.post('/api/order-status', async (req, res) => {
    const o = (await q('SELECT * FROM orders WHERE id = $1', [num(req.body.id)]))[0];
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    const to = String(req.body.status), ok = { awaiting_payment: ['cancelled'], payment_submitted: ['paid', 'cancelled'], paid: ['settled', 'cancelled'] };
    if (!(ok[o.status] || []).includes(to)) return res.status(400).json({ error: `Cannot change ${o.status} to ${to}.` });
    const payout = txt(req.body.payout_ref, 60), note = txt(req.body.note, 200);
    if (to === 'settled' && !payout) return res.status(400).json({ error: 'Enter the payout reference (UTR) of the transfer to the seller.' });
    await q('UPDATE orders SET status = $1, payout_ref = $2, note = $3 WHERE id = $4', [to, payout || o.payout_ref, note || o.note, o.id]);
    if (to === 'paid') await q("UPDATE listings SET status = 'sold' WHERE id = $1", [o.listing_id]);
    log('order_' + to, 'admin', `${o.ref} Rs ${o.amount}`);
    if (market) market.notifyOrder(o.ref);
    res.json({ ok: true });
  });

  r.get('/api/enquiries', async (_, res) => res.json(await q(
    `SELECT e.id, e.at, e.nick, e.phone, e.message, e.status, e.listing_id, l.title, l.kind, po.name AS poster, po.phone AS poster_phone
     FROM enquiries e LEFT JOIN listings l ON l.id = e.listing_id LEFT JOIN posters po ON po.id = l.poster_id ORDER BY e.id DESC LIMIT 300`)));
  r.post('/api/enquiry-status', async (req, res) => {
    const st = ['new', 'contacted', 'closed'].includes(req.body.status) ? req.body.status : null;
    if (!st) return res.status(400).json({ error: 'Invalid status.' });
    await q('UPDATE enquiries SET status = $1 WHERE id = $2', [st, num(req.body.id)]);
    res.json({ ok: true });
  });

  r.get('/api/trips', async (_, res) => res.json(await q('SELECT id, at, ref, nick, age, gender, destination, start_date, end_date, people, budget, notes, phone, status, group_name, admin_note FROM trips ORDER BY id DESC LIMIT 500')));
  // Bulk update: put many requests into one group at once, and send each traveller a note (shown in the app).
  r.post('/api/trip-update', async (req, res) => {
    const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(num).filter(Number.isInteger).slice(0, 200);
    if (!ids.length) return res.status(400).json({ error: 'No trip requests selected.' });
    const st = ['new', 'grouped', 'contacted', 'closed'].includes(req.body.status) ? req.body.status : 'grouped';
    const group = txt(req.body.group_name, 60), note = txt(req.body.admin_note, 300);
    const rows = await q(`SELECT id, ref, group_name, admin_note FROM trips WHERE id IN (${ids.join(',')})`);
    for (const t of rows) {
      await q('UPDATE trips SET status = $1, group_name = $2, admin_note = $3 WHERE id = $4', [st, group || t.group_name, note || t.admin_note, t.id]);
      if (market) market.notifyTrip(t.ref);
    }
    log('trip_group', 'admin', `${rows.length} request(s) -> ${st} ${group}`);
    res.json({ ok: true, updated: rows.length });
  });

  // ---------------- jobs & careers ----------------
  r.get('/api/recruiters', async (_, res) => res.json(await q('SELECT id, at, name, company, phone, city, ip, status FROM recruiters ORDER BY id DESC LIMIT 500')));
  r.post('/api/recruiter-status', async (req, res) => {
    const st = ['approved', 'rejected', 'suspended', 'pending'].includes(req.body.status) ? req.body.status : null;
    if (!st) return res.status(400).json({ error: 'Invalid status.' });
    await q('UPDATE recruiters SET status = $1 WHERE id = $2', [st, num(req.body.id)]);
    log('recruiter_' + st, 'admin', '#' + num(req.body.id)); res.json({ ok: true });
  });

  r.get('/api/resumes', async (_, res) => res.json(await q(
    'SELECT id, at, updated, expires, name, phone, city, headline, skills, exp, education, summary, expected, jobtype, share_file, file_size, file_hash, status, note FROM resumes ORDER BY (CASE WHEN status = \'pending\' THEN 0 ELSE 1 END), id DESC LIMIT 500')));
  r.post('/api/resume-status', async (req, res) => {
    const st = ['approved', 'rejected', 'hidden', 'pending'].includes(req.body.status) ? req.body.status : null;
    if (!st) return res.status(400).json({ error: 'Invalid status.' });
    const id = num(req.body.id), note = st === 'approved' ? '' : txt(req.body.note, 200);
    await q('UPDATE resumes SET status = $1, note = $2 WHERE id = $3', [st, note, id]);
    log('resume_' + st, 'admin', '#' + id); if (jobs) { jobs.notifyResume(id); if (st === 'approved') jobs.matchResume(id); }   // an approved resume is matched against the jobs that are already live
    res.json({ ok: true });
  });
  r.get('/api/resume-file/:id', async (req, res) => {
    const buf = jobs ? await jobs.fileOf(num(req.params.id)) : null;
    if (!buf) return res.status(404).send('No file.');
    log('resume_file_view', 'admin', '#' + num(req.params.id));
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="resume-${num(req.params.id)}.pdf"`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }).end(buf);
  });

  r.get('/api/openings', async (_, res) => {
    const rows = await q('SELECT j.id, j.at, j.title, j.company, j.descr, j.city, j.category, j.jobtype, j.exp, j.salary, j.status, rc.name AS recruiter, rc.phone AS recruiter_phone FROM jobs j LEFT JOIN recruiters rc ON rc.id = j.recruiter_id ORDER BY (CASE WHEN j.status = \'pending\' THEN 0 ELSE 1 END), j.id DESC LIMIT 300');
    const cnt = await q('SELECT job_id, COUNT(*) AS n FROM job_matches GROUP BY job_id');
    res.json(rows.map(x => ({ ...x, matches: Number((cnt.find(c => c.job_id === x.id) || {}).n) || 0 })));
  });
  r.post('/api/opening-status', async (req, res) => {
    const st = ['active', 'pending', 'removed', 'filled'].includes(req.body.status) ? req.body.status : null;
    if (!st) return res.status(400).json({ error: 'Invalid status.' });
    await q('UPDATE jobs SET status = $1 WHERE id = $2', [st, num(req.body.id)]);
    log('job_' + st, 'admin', '#' + num(req.body.id)); if (st === 'active' && jobs) jobs.matchJob(num(req.body.id));   // alert the candidates this job suits
    res.json({ ok: true });
  });

  // Where the admin connects people: a candidate accepted a recruiter's request, or applied to a job. Both phone numbers are shown here, nowhere else.
  r.get('/api/job-leads', async (_, res) => res.json(await q(
    `SELECT l.id, l.at, l.kind, l.status, l.message, r.name AS candidate, r.phone AS candidate_phone, r.headline, rc.name AS recruiter, rc.company, rc.phone AS recruiter_phone, j.title AS job
     FROM job_leads l LEFT JOIN resumes r ON r.id = l.resume_id LEFT JOIN recruiters rc ON rc.id = l.recruiter_id LEFT JOIN jobs j ON j.id = l.job_id
     ORDER BY (CASE WHEN l.status = 'accepted' THEN 0 WHEN l.kind = 'apply' AND l.status = 'new' THEN 0 ELSE 1 END), l.id DESC LIMIT 300`)));
  r.post('/api/job-lead-status', async (req, res) => {
    const st = ['connected', 'closed', 'new'].includes(req.body.status) ? req.body.status : null;
    if (!st) return res.status(400).json({ error: 'Invalid status.' });
    await q('UPDATE job_leads SET status = $1 WHERE id = $2', [st, num(req.body.id)]);
    log('lead_' + st, 'admin', '#' + num(req.body.id)); if (jobs) jobs.notifyLead(num(req.body.id)); res.json({ ok: true });
  });
  return r;
};
