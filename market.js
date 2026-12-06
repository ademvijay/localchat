// Local Buy & Sell, Real Estate listings, UPI orders, property enquiries and travel-trip requests.
//
// Money flow (Local Buy & Sell): buyer pays YOUR UPI ID -> buyer enters the 12-digit UTR -> you verify it in your bank app and
// mark the order "paid" in /admin -> you hand over / coordinate -> you pay the seller (minus COMMISSION_PCT) and mark "settled".
// Nothing here touches a bank API. To verify payments automatically, connect your payment gateway's webhook later.
const crypto = require('crypto');
const express = require('express');
const { q, qx, log, isMem } = require('./db');
const sec = require('./security');
const enc = b => isMem ? b.toString('base64') : b;
const dec = d => isMem ? Buffer.from(Buffer.from(d).toString(), 'base64') : Buffer.from(d);
let QRCode = null; try { QRCode = require('qrcode'); } catch { /* QR is optional; the UPI id and link are still shown */ }

const UPI_ID = (process.env.UPI_ID || '').trim();
const UPI_NAME = (process.env.UPI_NAME || 'LocalChat').trim().slice(0, 40);
const FEE_PCT = Math.max(0, Math.min(50, parseFloat(process.env.COMMISSION_PCT) || 5));
const AUTO_APPROVE = process.env.AUTO_APPROVE_LISTINGS === '1';
const LISTING_DAYS = parseInt(process.env.LISTING_DAYS) || 30;

const ITEM_CATS = ['Electronics', 'Furniture', 'Vehicles', 'Fashion', 'Books', 'Home appliances', 'Other'];
const PROP_TYPES = ['Apartment', 'House / Villa', 'Plot / Land', 'Commercial', 'PG / Hostel'];
const CONDITIONS = ['New', 'Like new', 'Used'];
const DEALS = ['Rent', 'Sale', 'PG'];
const FURNISH = ['Unfurnished', 'Semi-furnished', 'Fully furnished'];
const BHKS = ['', '1', '2', '3', '4+'];

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => new Date().toISOString();
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const int = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : NaN; };
const ins = (arr, off = 1) => arr.map((_, i) => '$' + (i + off)).join(',');
const newRef = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from(crypto.randomBytes(12), b => A[b % 32]).join(''); };   // 60 bits: a reference works like a password for the order/trip
const isRef = r => /^[A-HJ-NP-Z2-9]{12}$/.test(r);
const phoneOf = v => { const d = String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); return /^[6-9]\d{9}$/.test(d) ? d : ''; };
const validDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));

// Identify the real file type from its first bytes (never trust the browser's mime type).
const sniff = b => {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.subarray(4, 8).toString() === 'ftyp') return 'video/mp4';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  return null;
};
const MAX_IMG = 6e5, MAX_VID = 5e6;

const hits = new Map();   // simple in-memory rate limiter
const limit = (key, n, ms) => {
  const t = Date.now(), a = (hits.get(key) || []).filter(x => t - x < ms);
  if (a.length >= n) { hits.set(key, a); return false; }
  a.push(t); hits.set(key, a); return true;
};
setInterval(() => { const t = Date.now(); for (const [k, a] of hits) if (!a.some(x => t - x < 864e5)) hits.delete(k); }, 36e5).unref();

module.exports = ({ app, io, users, clean }) => {
  const posterByKey = async key => {
    if (!/^[0-9a-f]{32}$/.test(String(key || ''))) return null;
    return (await q('SELECT id, name, status FROM posters WHERE key_hash = $1', [sha(key)]))[0] || null;
  };

  // ------------------------------------------------------------ HTTP: media upload + serving
  const uploadGate = async (req, res, next) => {   // runs BEFORE the body is read
    try {
      if (!sec.rate('upip:' + sec.ipOfReq(req), 60, 600e3)) return res.status(429).json({ error: 'Too many uploads. Try again later.' });
      if ((parseInt(req.headers['content-length']) || 0) > 5.5e6) return res.status(413).json({ error: 'File is too large.' });
      const po = await posterByKey(req.headers['x-poster-key']);
      if (!po || po.status !== 'approved') return res.status(403).json({ error: 'Your seller account is not approved yet.' });
      req.poster = po; next();
    } catch (e) { res.status(500).json({ error: 'Upload failed.' }); }
  };
  app.post('/market/upload', sec.sameOriginOnly, uploadGate, express.raw({ type: () => true, limit: '5.5mb' }), async (req, res) => {
    try {
      const po = req.poster;
      const b = req.body;
      if (!Buffer.isBuffer(b) || !b.length) return res.status(400).json({ error: 'No file received.' });
      const mime = sniff(b);
      if (!mime) return res.status(400).json({ error: 'Only JPG, PNG, WebP images and MP4/WebM videos are allowed.' });
      const video = mime.startsWith('video/');
      if (b.length > (video ? MAX_VID : MAX_IMG)) return res.status(413).json({ error: video ? 'Video must be under 5 MB.' : 'Image is too large.' });
      if (!limit('up:' + po.id, 40, 36e5)) return res.status(429).json({ error: 'Too many uploads. Try again later.' });
      const id = crypto.randomBytes(8).toString('hex');
      await qx('INSERT INTO media (id, at, poster_id, listing_id, mime, size, data) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, now(), po.id, null, mime, b.length, enc(b)]);
      res.json({ id, mime });
    } catch (e) { console.error('upload', e.message); res.status(500).json({ error: 'Upload failed.' }); }
  });
  app.use('/market', (err, req, res, next) =>
    res.status(err.status || 400).json({ error: err.type === 'entity.too.large' ? 'File is too large.' : 'Bad upload.' }));

  app.get('/media/:id', async (req, res) => {
    const r = /^[0-9a-f]{16}$/.test(req.params.id) ? await q('SELECT mime, data FROM media WHERE id = $1', [req.params.id]) : [];
    if (!r[0]) return res.status(404).end();
    const buf = dec(r[0].data);
    res.set({ 'Content-Type': r[0].mime, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'same-origin' });   // an uploaded file can never run as a page
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');   // range support so videos can seek on phones
    if (m && (m[1] || m[2])) {
      const s = m[1] ? +m[1] : Math.max(0, buf.length - +m[2]);
      const e = m[1] && m[2] ? Math.min(+m[2], buf.length - 1) : buf.length - 1;
      if (s > e || s >= buf.length) return res.status(416).set('Content-Range', `bytes */${buf.length}`).end();
      return res.status(206).set({ 'Content-Range': `bytes ${s}-${e}/${buf.length}`, 'Content-Length': e - s + 1 }).end(buf.subarray(s, e + 1));
    }
    res.set('Content-Length', buf.length).end(buf);
  });

  // ------------------------------------------------------------ notifications (also used by admin.js)
  const notifyOrder = async ref => {
    const o = (await q('SELECT o.ref, o.status, o.amount, o.poster_id, l.title FROM orders o LEFT JOIN listings l ON l.id = o.listing_id WHERE o.ref = $1', [ref]))[0];
    if (!o) return;
    for (const [id, u] of users) {
      const buyer = u.refs && u.refs.has(o.ref);
      if (buyer || (u.poster && u.poster.id === o.poster_id)) io.to(id).emit('order-update', { ref: o.ref, status: o.status, title: o.title, amount: o.amount, buyer: !!buyer });
    }
  };
  const notifyTrip = async ref => {
    const t = (await q('SELECT ref, destination, status, group_name, admin_note FROM trips WHERE ref = $1', [ref]))[0];
    if (!t) return;
    for (const [id, u] of users) if (u.tripRefs && u.tripRefs.has(ref)) io.to(id).emit('trip-update', t);
  };

  // ------------------------------------------------------------ socket events
  const attach = socket => {
    const on = (ev, fn) => socket.on(ev, async (p, ack) => {
      if (typeof p === 'function') { ack = p; p = {}; }
      ack = typeof ack === 'function' ? ack : () => {};
      const u = users.get(socket.id);
      if (!u) return ack({ ok: false, err: 'Join the chat first.' });
      u.refs = u.refs || new Set(); u.tripRefs = u.tripRefs || new Set();
      try { await fn(u, p && typeof p === 'object' ? p : {}, ack); }
      catch (e) { console.error(ev, e.message); ack({ ok: false, err: 'Something went wrong. Please try again.' }); }
    });
    const err = (ack, msg) => ack({ ok: false, err: msg });

    // ---- seller / poster registration ("register with me") ----
    on('poster-register', async (u, p, ack) => {
      const name = str(p.name, 40), city = str(p.city, 40), phone = phoneOf(p.phone), upi = str(p.upi, 60);
      if (name.length < 2) return err(ack, 'Enter your name.');
      if (!phone) return err(ack, 'Enter a valid 10-digit mobile number.');
      if (city.length < 2) return err(ack, 'Enter your city.');
      if (upi && !/^[\w.\-]{2,}@[a-z][a-z0-9]+$/i.test(upi)) return err(ack, 'Enter a valid UPI ID like name@bank, or leave it blank.');
      if (!limit('reg:' + u.ip, 3, 864e5)) return err(ack, 'Too many registrations from your network today.');
      const key = crypto.randomBytes(16).toString('hex');
      const r = await qx('INSERT INTO posters (at, name, phone, city, upi, key_hash, ip, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
        [now(), name, phone, city, upi, sha(key), u.ip, 'pending']);
      log('poster_register', u.nick, `#${r[0].id} ${name}`);
      ack({ ok: true, key });
    });

    on('poster-login', async (u, p, ack) => {
      if (!limit('plogin:' + u.ip, 20, 600e3)) return err(ack, 'Too many attempts. Please wait a few minutes.');
      const r = await posterByKey(p.key);
      if (!r) return err(ack, 'Seller key not recognised.');
      u.poster = r.status === 'approved' ? { id: r.id, name: r.name } : null;
      ack({ ok: true, status: r.status, name: r.name });
    });

    const approved = async u => {
      if (!u.poster) return false;
      const r = (await q('SELECT status FROM posters WHERE id = $1', [u.poster.id]))[0];
      if (!r || r.status !== 'approved') { u.poster = null; return false; }
      return true;
    };

    // ---- listings ----
    on('listing-create', async (u, p, ack) => {
      if (!(await approved(u))) return err(ack, 'Log in with an approved seller account first.');
      const kind = p.kind === 'property' ? 'property' : 'item';
      const title = clean(str(p.title, 80), 80), descr = clean(str(p.descr, 600), 600), city = clean(str(p.city, 40), 40);
      const price = int(p.price), cat = str(p.category, 30);
      if (title.length < 3) return err(ack, 'Enter a title.');
      if (city.length < 2) return err(ack, 'Enter the city.');
      if (!(price >= 1 && price <= (kind === 'property' ? 1e9 : 1e7))) return err(ack, 'Enter a valid price in rupees.');
      let meta;
      if (kind === 'item') {
        if (!ITEM_CATS.includes(cat)) return err(ack, 'Choose a category.');
        meta = { condition: CONDITIONS.includes(p.meta?.condition) ? p.meta.condition : 'Used' };
      } else {
        if (!PROP_TYPES.includes(cat)) return err(ack, 'Choose a property type.');
        const m = p.meta || {};
        meta = { deal: DEALS.includes(m.deal) ? m.deal : 'Rent', bhk: BHKS.includes(m.bhk) ? m.bhk : '',
          furnished: FURNISH.includes(m.furnished) ? m.furnished : '', area: Math.max(0, Math.min(1e5, int(m.area) || 0)),
          locality: clean(str(m.locality, 40), 40) };
      }
      const ids = [...new Set(Array.isArray(p.mediaIds) ? p.mediaIds.filter(x => /^[0-9a-f]{16}$/.test(x)) : [])].slice(0, 5);
      const files = ids.length ? await q(`SELECT id, mime FROM media WHERE id IN (${ins(ids, 2)}) AND poster_id = $1 AND listing_id IS NULL`, [u.poster.id, ...ids]) : [];
      if (files.filter(f => f.mime.startsWith('image/')).length < 1) return err(ack, 'Add at least one photo.');
      if (files.filter(f => f.mime.startsWith('video/')).length > 1) return err(ack, 'Only one video per listing.');
      if (!limit('lst:' + u.poster.id, 20, 864e5)) return err(ack, 'Daily listing limit reached.');
      const status = AUTO_APPROVE ? 'active' : 'pending';
      const r = await qx('INSERT INTO listings (at, expires, poster_id, kind, title, descr, price, city, category, meta, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id',
        [now(), new Date(Date.now() + LISTING_DAYS * 864e5).toISOString(), u.poster.id, kind, title, descr, price, city, cat, JSON.stringify(meta), status]);
      await qx(`UPDATE media SET listing_id = $1 WHERE id IN (${ins(files.map(f => f.id), 2)})`, [r[0].id, ...files.map(f => f.id)]);
      log('listing', u.nick, `#${r[0].id} ${kind} ${title} (${status})`);
      ack({ ok: true, id: r[0].id, status });
    });

    const withMedia = async rows => {
      const ids = rows.map(r => r.id);
      const media = ids.length ? await q(`SELECT id, listing_id, mime FROM media WHERE listing_id IN (${ids.join(',')}) ORDER BY at`) : [];
      return rows.map(r => ({ ...r, meta: (() => { try { return JSON.parse(r.meta || '{}'); } catch { return {}; } })(),
        media: media.filter(m => m.listing_id === r.id).map(m => ({ id: m.id, mime: m.mime })) }));
    };

    on('listings', async (u, p, ack) => {
      const kind = p.kind === 'property' ? 'property' : 'item', f = p.filters || {};
      const where = ['l.kind = $1', "l.status = 'active'", 'l.expires > $2'], args = [kind, now()];
      const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
      if (Array.isArray(p.ids)) {
        const ids = p.ids.map(Number).filter(Number.isInteger).slice(0, 50);
        if (!ids.length) return ack({ ok: true, listings: [] });
        where.push(`l.id IN (${ids.join(',')})`);
      }
      if (f.q) add('LOWER(l.title) LIKE ?', '%' + str(f.q, 40).toLowerCase() + '%');
      if (f.category) add('l.category = ?', str(f.category, 30));
      if (f.city) add('LOWER(l.city) LIKE ?', '%' + str(f.city, 40).toLowerCase() + '%');
      if (int(f.min) > 0) add('l.price >= ?', int(f.min));
      if (int(f.max) > 0) add('l.price <= ?', int(f.max));
      let rows = await q(`SELECT l.id, l.at, l.title, l.descr, l.price, l.city, l.category, l.meta, l.poster_id, po.name AS poster
        FROM listings l JOIN posters po ON po.id = l.poster_id WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT 150`, args);
      rows = await withMedia(rows);
      rows = rows.filter(l => (!f.deal || l.meta.deal === f.deal) && (!f.bhk || l.meta.bhk === f.bhk) && (!f.furnished || l.meta.furnished === f.furnished)).slice(0, 40);
      ack({ ok: true, listings: rows.map(({ poster_id, ...l }) => ({ ...l, mine: !!(u.poster && u.poster.id === poster_id) })) });
    });

    on('listing-mine', async (u, p, ack) => {
      if (!(await approved(u))) return err(ack, 'Log in with an approved seller account first.');
      const rows = await q('SELECT id, at, expires, kind, title, price, city, category, meta, status FROM listings WHERE poster_id = $1 ORDER BY id DESC LIMIT 100', [u.poster.id]);
      ack({ ok: true, listings: (await withMedia(rows)).map(l => ({ ...l, descr: '' })) });
    });

    on('listing-update', async (u, p, ack) => {
      if (!(await approved(u))) return err(ack, 'Log in with an approved seller account first.');
      const st = ['sold', 'removed'].includes(p.status) ? p.status : null;
      if (!st) return err(ack, 'Invalid change.');
      await qx('UPDATE listings SET status = $1 WHERE id = $2 AND poster_id = $3', [st, parseInt(p.id), u.poster.id]);
      log('listing_' + st, u.nick, '#' + parseInt(p.id));
      ack({ ok: true });
    });

    on('listing-report', async (u, p, ack) => {
      const id = parseInt(p.id);
      if (!limit('lrep:' + u.ip, 10, 864e5)) return err(ack, 'Too many reports today.');
      await qx('INSERT INTO reports (at, by_nick, against_nick, against_ip, room, reason, evidence, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [now(), u.nick, 'LISTING #' + id, '', u.room, str(p.reason, 200), '', 'open']);
      log('report', u.nick, `against listing #${id}`);
      ack({ ok: true });
    });

    // ---- orders (Local Buy & Sell): buyer pays the admin's UPI, never the seller directly ----
    on('order-create', async (u, p, ack) => {
      if (!UPI_ID) return err(ack, 'Online payments are not set up yet. Please check back soon.');
      const l = (await q("SELECT id, title, price, poster_id FROM listings WHERE id = $1 AND kind = 'item' AND status = 'active' AND expires > $2", [parseInt(p.listingId), now()]))[0];
      if (!l) return err(ack, 'This item is no longer available.');
      if (u.poster && u.poster.id === l.poster_id) return err(ack, 'You cannot buy your own item.');
      if (!limit('ord:' + u.ip, 8, 36e5)) return err(ack, 'Too many orders. Please try again later.');
      const amount = l.price, fee = Math.round(amount * FEE_PCT / 100), ref = newRef();
      await qx('INSERT INTO orders (at, ref, listing_id, poster_id, buyer_nick, buyer_ip, amount, fee, utr, status, payout_ref, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [now(), ref, l.id, l.poster_id, u.nick, u.ip, amount, fee, '', 'awaiting_payment', '', '']);
      u.refs.add(ref);
      log('order', u.nick, `${ref} listing #${l.id} Rs ${amount}`);
      const link = `upi://pay?pa=${UPI_ID}&pn=${encodeURIComponent(UPI_NAME)}&am=${amount}.00&cu=INR&tn=${encodeURIComponent('LocalChat ' + ref)}`;
      const qr = QRCode ? await QRCode.toDataURL(link, { margin: 1, width: 240 }) : '';
      ack({ ok: true, order: { ref, title: l.title, amount, status: 'awaiting_payment' }, upi: { id: UPI_ID, name: UPI_NAME, link, qr } });
    });

    on('order-utr', async (u, p, ack) => {
      const ref = String(p.ref || ''), utr = String(p.utr || '').replace(/\s/g, '');
      if (!limit('utr:' + u.ip, 12, 36e5)) return err(ack, 'Too many attempts. Please try again later.');
      if (!isRef(ref) || !u.refs.has(ref)) return err(ack, 'Order not found.');
      if (!/^\d{12}$/.test(utr)) return err(ack, 'Enter the 12-digit UTR / transaction ID from your UPI app.');
      const dup = await q('SELECT ref FROM orders WHERE utr = $1', [utr]);
      if (dup.length) return err(ack, 'That transaction ID has already been used.');
      const o = (await q('SELECT status FROM orders WHERE ref = $1', [ref]))[0];
      if (!o || o.status !== 'awaiting_payment') return err(ack, 'This order is not waiting for payment.');
      await qx("UPDATE orders SET utr = $1, status = 'payment_submitted' WHERE ref = $2", [utr, ref]);
      log('order_utr', u.nick, `${ref} utr ${utr}`);
      ack({ ok: true });
    });

    on('orders-mine', async (u, p, ack) => {
      const refs = (Array.isArray(p.refs) ? p.refs : []).filter(isRef).slice(0, 30);
      if (!refs.length) return ack({ ok: true, orders: [] });
      if (!limit('lookup:' + socket.id, 20, 60e3)) return err(ack, 'Too many requests. Please wait a moment.');
      const rows = await q(`SELECT o.ref, o.at, o.amount, o.status, l.title FROM orders o LEFT JOIN listings l ON l.id = o.listing_id WHERE o.ref IN (${ins(refs)}) ORDER BY o.id DESC`, refs);
      rows.forEach(o => u.refs.add(o.ref));   // only real orders are linked to this session
      ack({ ok: true, orders: rows });
    });

    on('poster-orders', async (u, p, ack) => {
      if (!(await approved(u))) return err(ack, 'Log in with an approved seller account first.');
      const rows = await q('SELECT o.ref, o.at, o.amount, o.fee, o.status, l.title FROM orders o LEFT JOIN listings l ON l.id = o.listing_id WHERE o.poster_id = $1 AND o.status <> $2 ORDER BY o.id DESC LIMIT 100', [u.poster.id, 'awaiting_payment']);
      ack({ ok: true, orders: rows.map(o => ({ ref: o.ref, at: o.at, title: o.title, amount: o.amount, payout: o.amount - o.fee, status: o.status })) });
    });

    // ---- property / item enquiries (go to the admin, who connects both sides; no phone numbers appear in chat) ----
    on('enquiry', async (u, p, ack) => {
      const id = parseInt(p.listingId), phone = p.phone ? phoneOf(p.phone) : '', msg = str(p.message, 300);
      if (p.phone && !phone) return err(ack, 'Enter a valid 10-digit mobile number, or leave it blank.');
      const l = (await q("SELECT id FROM listings WHERE id = $1 AND status = 'active'", [id]))[0];
      if (!l) return err(ack, 'This listing is no longer available.');
      if (!limit('enq:' + u.ip + ':' + id, 1, 36e5) || !limit('enq:' + u.ip, 10, 864e5)) return err(ack, 'You have already sent an enquiry. Please wait a while.');
      await qx('INSERT INTO enquiries (at, listing_id, nick, ip, phone, message, status) VALUES ($1,$2,$3,$4,$5,$6,$7)', [now(), id, u.nick, u.ip, phone, msg, 'new']);
      log('enquiry', u.nick, `listing #${id}`);
      ack({ ok: true });
    });

    // ---- travel group ----
    on('trip-register', async (u, p, ack) => {
      const dest = str(p.destination, 60), people = int(p.people), budget = str(p.budget, 40), notes = str(p.notes, 300);
      const phone = p.phone ? phoneOf(p.phone) : '', today = new Date().toISOString().slice(0, 10);
      const start = validDate(p.start_date) ? p.start_date : '', end = validDate(p.end_date) ? p.end_date : '';
      if (dest.length < 2) return err(ack, 'Where do you want to go?');
      if (!(people >= 1 && people <= 50)) return err(ack, 'How many people are travelling (1 to 50)?');
      if (p.phone && !phone) return err(ack, 'Enter a valid 10-digit mobile number, or leave it blank.');
      if (start && start < today) return err(ack, 'Start date is in the past.');
      if (start && end && end < start) return err(ack, 'End date is before the start date.');
      if (!limit('trip:' + u.ip, 5, 864e5)) return err(ack, 'Too many trip requests today.');
      const ref = newRef();
      await qx('INSERT INTO trips (at, ref, nick, age, gender, ip, destination, start_date, end_date, people, budget, notes, phone, status, group_name, admin_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)',
        [now(), ref, u.nick, u.age, u.gender, u.ip, dest, start, end, people, budget, notes, phone, 'new', '', '']);
      u.tripRefs.add(ref);
      log('trip', u.nick, `${ref} ${dest} x${people}`);
      ack({ ok: true, ref });
    });

    on('trips-mine', async (u, p, ack) => {
      const refs = (Array.isArray(p.refs) ? p.refs : []).filter(isRef).slice(0, 30);
      if (!refs.length) return ack({ ok: true, trips: [] });
      if (!limit('lookup:' + socket.id, 20, 60e3)) return err(ack, 'Too many requests. Please wait a moment.');
      const rows = await q(`SELECT ref, destination, start_date, end_date, people, status, group_name, admin_note FROM trips WHERE ref IN (${ins(refs)}) ORDER BY id DESC`, refs);
      rows.forEach(t => u.tripRefs.add(t.ref));
      ack({ ok: true, trips: rows });
    });
  };

  return { attach, notifyOrder, notifyTrip, feePct: FEE_PCT, upiConfigured: !!UPI_ID };
};
