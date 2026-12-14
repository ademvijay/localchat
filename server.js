const express = require('express');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const { Server } = require('socket.io');
const { q, log, init, purge } = require('./db');
const sec = require('./security');

const MAX_CONN_PER_IP = parseInt(process.env.MAX_CONN_PER_IP) || 20;   // phones on one mobile network share an address, so keep this generous
const MAX_USERS = parseInt(process.env.MAX_USERS) || 5000;
const JOIN_PER_MIN = parseInt(process.env.JOIN_PER_MIN) || 15;
const MAX_PRIVATE = parseInt(process.env.MAX_PRIVATE_CHATS) || 5;
// Phones freeze or drop the connection when you open another app. A person whose connection drops stays here (shown as "away") for this long, so coming back puts them straight back where they were.
const GRACE_MS = (parseInt(process.env.RECONNECT_GRACE_SECONDS) || 130) * 1000;      // private chats one person can have open at the same time

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);
// allowRequest: refuse websocket/polling connections that come from OTHER websites (cross-site WebSocket hijacking)
const io = new Server(server, {
  maxHttpBufferSize: 3.5e6,
  pingInterval: 25e3, pingTimeout: 60e3,                                   // be patient with phones that pause the page for a while
  connectionStateRecovery: { maxDisconnectionDuration: 2 * 60e3, skipMiddlewares: true },   // a browser that reconnects within 2 minutes gets its old session (same id, same rooms, missed messages) back
  allowRequest: (req, cb) => cb(null, sec.originOk(req.headers.origin, req.headers.host)) });
app.use(sec.headers);
app.use(sec.limiter({ max: 600, windowMs: 60e3, name: 'all' }));
// The page calls this when it is really being closed or reloaded (not when a phone just switches apps), so the person leaves immediately instead of waiting out the grace period.
app.post('/bye', sec.sameOriginOnly, express.text({ type: () => true, limit: '1kb' }), (req, res) => {
  const token = String(req.body || '').trim();
  if (/^[0-9a-f]{32}$/.test(token)) {
    const hit = [...users].find(([, u]) => u.token === token);
    if (hit) { const sk = io.sockets.sockets.get(hit[0]); if (sk) sk.disconnect(true); else finalize(hit[0]); }
  }
  res.status(204).end();
});
app.use(express.static(__dirname + '/public'));
app.get('/ice', (_, res) => {
  let s; try { s = JSON.parse(process.env.ICE_SERVERS || ''); } catch { s = [{ urls: 'stun:stun.l.google.com:19302' }]; }
  res.json(s);
});
app.get('/health', (_, res) => res.send('ok'));
app.get('/rooms', (_, res) => res.json(ROOMS));

const ROOMS = ['Hyderabad','Vijayawada','Visakhapatnam','Guntur','Rajahmundry','Bengaluru','Chennai','Mumbai','Delhi','Kolkata','Pune',
  'Jobs & Careers','Cricket','Local Buy & Sell','Real Estate','Travel Group','Language Practice','Students'];
const history = Object.fromEntries(ROOMS.map(r => [r, []]));
const users = new Map(); // socket.id -> {nick, room, last}
const BAD = ['fuck','bitch','porn','sex','nude','chut','madarchod','bhenchod']; // extend this list
// Removes links, e-mail addresses and phone numbers (also when written with spaces, dashes or +91) so people cannot trade contact details in chat.
const clean = (t, max = 300) => String(t).replace(/\s+/g, ' ').trim().slice(0, max)
  .replace(/https?:\/\/\S+|www\.\S+/gi, '[link removed]')
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email removed]')
  .replace(/\+?\d(?:[\s\-.()]*\d){7,}/g, '[number removed]')
  .replace(new RegExp(BAD.join('|'), 'gi'), m => '*'.repeat(m.length));

// ---- nickname rules (used by the live availability check and by join) ----
const canon = n => n.toLowerCase().replace(/[ _]/g, '');    // "Ravi", "ravi" and "R_avi" count as the same name, so nobody can impersonate
const RESERVED = /^(admin|administrator|moderator|mod|support|localchat|system|staff|owner|official)\d*$/i;
function checkNick(raw) {
  const nick = String(raw || '').replace(/[^\w ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 15);
  if (nick.length < 3 || canon(nick).length < 3) return { err: 'Nickname must be at least 3 letters or numbers.' };
  if (BAD.some(b => canon(nick).includes(b))) return { err: 'Choose a different nickname.' };
  if (RESERVED.test(nick.replace(/ /g, ''))) return { err: 'That nickname is reserved.' };
  const used = n => [...users.values()].some(u => canon(u.nick) === canon(n));
  if (used(nick)) {
    const suggestions = [];
    for (let i = 0; i < 30 && suggestions.length < 3; i++) { const c = nick.slice(0, 12) + (10 + Math.floor(Math.random() * 90)); if (!suggestions.includes(c) && !used(c)) suggestions.push(c); }
    return { err: 'User already present with this nickname. Please choose another name.', suggestions };
  }
  return { nick };
}

const roomUsers = r => [...users].filter(([, u]) => u.room === r).map(([id, u]) => ({ id, nick: u.nick, hidden: u.hidden, age: u.age, gender: u.gender, away: !!u.away }));
const counts = () => Object.fromEntries(ROOMS.map(r => [r, roomUsers(r).length]));
// Updates are batched (150 ms) so one person joining/leaving/hiding repeatedly cannot trigger a flood of broadcasts to everyone.
const dirty = new Set(); let pushTimer = null;
const push = r => {
  dirty.add(r); if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null; for (const room of dirty) io.to(room).emit('users', roomUsers(room).filter(u => !u.hidden));
    dirty.clear(); io.emit('counts', counts());
  }, 150);
};
const pairs = new Set(), reqs = new Map(), bans = new Set();
const asks = new Map();      // "from>to" -> time of an OPEN private-chat request (a reply is only accepted for these)
const pmHist = new Map();    // pair key -> last 10 private messages, kept in memory ONLY while the chat is open (attached to a report if someone reports it)
const pairCount = id => { let n = 0; for (const k of pairs) if (k.split('|').includes(id)) n++; return n; };
const ipOf = sec.ipOfSocket;   // trusted client address (X-Forwarded-For can be forged, see security.js)
const conns = new Map();       // ip -> number of open connections
const kick = (id, msg) => { const s = io.sockets.sockets.get(id); if (s) { s.emit('err', msg); s.disconnect(true); } else if (users.get(id) && users.get(id).away) finalize(id); };

// The person is really gone (left, was removed, or did not come back in time): tidy up everything.
function finalize(id) {
  const u = users.get(id); if (!u) return; clearTimeout(u.grace);
  if (u.call) { const o = users.get(u.call); if (o) o.call = null; io.to(u.call).emit('call-end', { id }); }
  if (u.sid) q('UPDATE sessions SET logout_at = $1 WHERE id = $2', [new Date().toISOString(), u.sid]);
  log('logout', u.nick, `online ${Math.round((Date.now() - u.at) / 60000)} min`);
  users.delete(id);
  for (const k of [...pairs]) if (k.split('|').includes(id)) {
    pairs.delete(k); pmHist.delete(k);
    const other = k.split('|').find(x => x !== id); if (other) io.to(other).emit('pm-gone', { id, nick: u.nick });
  }
  for (const k of [...reqs.keys()]) if (k.split('>').includes(id)) reqs.delete(k);
  for (const k of [...asks.keys()]) if (k.split('>').includes(id)) asks.delete(k);
  if (u.room) { sys(u.room, `${u.nick} left`); push(u.room); }
}
const market = require('./market')({ app, io, users, clean });
const jobs = require('./jobs')({ app, io, users, clean });
app.use('/admin', require('./admin')({ io, users, bans, q, log, kick, market, jobs }));
const key = (a, b) => [a, b].sort().join('|');
const sys = (r, text) => io.to(r).emit('system', text);

function enter(socket, room) {
  const u = users.get(socket.id);
  if (u.room) { socket.leave(u.room); const old = u.room; u.room = null; sys(old, `${u.nick} left`); push(old); }
  u.room = room; socket.join(room);
  socket.emit('joined', { room, history: history[room], token: u.token });
  sys(room, `${u.nick} joined`); push(room);
}

io.on('connection', socket => {
  const ip = ipOf(socket), ua = String(socket.handshake.headers['user-agent'] || '').slice(0, 200);
  if (bans.has(ip)) { log('banned_attempt', ip, ua); socket.emit('err', 'You have been banned from this site.'); return socket.disconnect(true); }
  if ((conns.get(ip) || 0) >= MAX_CONN_PER_IP) { socket.emit('err', 'Too many connections from your network. Close other tabs and try again.'); return socket.disconnect(true); }
  conns.set(ip, (conns.get(ip) || 0) + 1);
  socket.on('disconnect', () => { const n = (conns.get(ip) || 1) - 1; n ? conns.set(ip, n) : conns.delete(ip); });
  sec.guard(socket, () => log('abuse', ip, 'event flood, disconnected'));
  // Every handler runs inside this wrapper: a malformed or hostile payload can no longer throw and crash the whole server.
  const on = (ev, fn) => socket.on(ev, (p, ack) => {
    try { fn(p == null || typeof p === 'function' ? {} : p, typeof p === 'function' ? p : ack); }
    catch (e) { console.error(`handler "${ev}" failed:`, e.message); }
  });
  on('join', ({ nick, adult, room, age, gender, token }) => {
    if (users.has(socket.id)) return;
    if (!sec.rate('join:' + ip, JOIN_PER_MIN, 60e3)) return socket.emit('err', 'Too many attempts. Wait a minute and try again.');
    if (users.size >= MAX_USERS) return socket.emit('err', 'The chat is full right now. Please try again shortly.');
    if (!adult) return socket.emit('err', 'You must confirm you are 18 or older.');
    age = parseInt(age);
    if (!(age >= 18 && age <= 99)) return socket.emit('err', 'Enter a valid age (18 or above).');
    gender = ['Male', 'Female', 'Other'].includes(gender) ? gender : '';
    // Coming back after the connection was lost (new page load or an expired recovery): the secret token proves this is the same person, so the "away" copy is replaced
    let resumed = false;
    if (typeof token === 'string' && /^[0-9a-f]{32}$/.test(token)) {
      const ghost = [...users].find(([gid, g]) => g.token === token && gid !== socket.id);
      if (ghost && !bans.has(ghost[1].ip)) {
        const old = io.sockets.sockets.get(ghost[0]);   // still connected? (a duplicated tab) then that window is closed: one chat per person
        if (old) { old.emit('err', 'You opened LocalChat in another window, so this one was closed.'); old.disconnect(true); }
        finalize(ghost[0]); resumed = true;
      }
    }
    const c = checkNick(nick); if (c.err) return socket.emit('err', c.err);
    nick = c.nick;
    const mine = crypto.randomBytes(16).toString('hex');
    users.set(socket.id, { nick, room: null, last: 0, hidden: false, call: null, blocked: new Set(), ip, ua, age, gender, at: Date.now(), sid: null, token: mine, away: false });
    socket.emit('token', { token: mine, resumed });
    const first = ROOMS.includes(room) ? room : ROOMS[0];
    q('INSERT INTO sessions (nick, age, gender, ip, ua, room, login_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [nick, age, gender, ip, ua, first, new Date().toISOString()])
      .then(r => { const u = users.get(socket.id); if (u && r[0]) u.sid = r[0].id; });
    log('login', nick, `${ip} age ${age}`);
    enter(socket, first);
  });

  market.attach(socket);
  jobs.attach(socket);

  // live "is this nickname free?" check on the login screen
  on('nick-check', ({ nick }, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    if (users.has(socket.id)) return ack({ ok: false, err: 'You have already joined.' });
    if (!sec.rate('nick:' + ip, 60, 60e3)) return ack({ ok: false, err: 'Please slow down a little.' });
    const c = checkNick(nick);
    ack(c.err ? { ok: false, err: c.err, suggestions: c.suggestions || [] } : { ok: true, nick: c.nick });
  });

  on('switch', room => { if (users.has(socket.id) && ROOMS.includes(room)) enter(socket, room); });

  on('msg', text => {
    const u = users.get(socket.id); if (!u || typeof text !== 'string') return;
    const now = Date.now();
    if (now - u.last < 800) return socket.emit('err', 'You are sending messages too fast.');
    u.last = now;
    const t = clean(text); if (!t) return;
    const m = { id: socket.id, nick: u.nick, text: t, ts: now };
    history[u.room].push(m); if (history[u.room].length > 50) history[u.room].shift();
    io.to(u.room).emit('msg', m);
  });

  on('hide', v => { const u = users.get(socket.id); if (u) { u.hidden = !!v; push(u.room); } });

  on('block', id => { const u = users.get(socket.id); if (u && typeof id === 'string' && u.blocked.size < 300) { u.blocked.add(id); const t = users.get(id); log('block', u.nick, t ? t.nick : id); } });

  on('pm-request', ({ to }) => {
    const u = users.get(socket.id), v = users.get(to);
    if (!u || !v || to === socket.id) return;
    if (v.blocked.has(socket.id)) return socket.emit('pm-declined', { id: to, nick: v.nick });   // looks like a normal decline, so a block is not revealed
    if (v.away) return socket.emit('pm-failed', { id: to, err: `${v.nick} is away for a moment (probably using another app). Try again in a minute.` });
    const fail = err => socket.emit('pm-failed', { id: to, err });   // the requester's waiting window is closed and the reason is shown
    if (!sec.rate('pmr:' + socket.id, 15, 60e3)) return fail('Too many requests. Please wait a moment.');
    if (pairs.has(key(socket.id, to))) return socket.emit('pm-accepted', { id: to, nick: v.nick });
    if (pairCount(socket.id) >= MAX_PRIVATE) return fail(`You already have ${MAX_PRIVATE} private chats open. Close one (×) before starting another.`);
    const k = socket.id + '>' + to;
    if (Date.now() - (reqs.get(k) || 0) < 60000) return socket.emit('pm-failed', { id: to, err: 'Request already sent. Wait a minute before asking again.', keep: true });
    reqs.set(k, Date.now()); asks.set(k, Date.now());
    io.to(to).emit('pm-request', { id: socket.id, nick: u.nick });
  });

  on('pm-reply', ({ to, ok }) => {
    const u = users.get(socket.id), v = users.get(to); if (!u || !v) return;
    // A reply only counts if that person really sent a request (and recently). Without this check anyone could force a private chat on anyone.
    const k = to + '>' + socket.id, t = asks.get(k); asks.delete(k);
    if (!t || Date.now() - t > 10 * 60e3) return;
    if (!ok) return io.to(to).emit('pm-declined', { id: socket.id, nick: u.nick });
    if (pairCount(socket.id) >= MAX_PRIVATE) { socket.emit('err', `You already have ${MAX_PRIVATE} private chats open. Close one (×) first.`); return io.to(to).emit('pm-declined', { id: socket.id, nick: u.nick }); }
    if (pairCount(to) >= MAX_PRIVATE) { socket.emit('err', `${v.nick} has too many private chats open right now.`); return io.to(to).emit('err', `Close a private chat (×) before ${u.nick} can join you.`); }
    pairs.add(key(socket.id, to)); reqs.delete(k); log('pm_start', u.nick, 'with ' + v.nick);
    socket.emit('pm-accepted', { id: to, nick: v.nick });
    io.to(to).emit('pm-accepted', { id: socket.id, nick: u.nick });
  });

  // either person can end a private chat; a new request is needed to talk again
  on('pm-end', ({ to }) => {
    const u = users.get(socket.id), v = users.get(to), pk = key(socket.id, to); if (!u) return;
    if (asks.delete(socket.id + '>' + to)) io.to(to).emit('pm-cancelled', { id: socket.id });   // closing a window whose request was never answered withdraws the request
    if (!pairs.delete(pk)) return;
    pmHist.delete(pk); reqs.delete(socket.id + '>' + to); reqs.delete(to + '>' + socket.id);
    if (u.call === to) { u.call = null; if (v) v.call = null; io.to(to).emit('call-end', { id: socket.id }); }
    log('pm_end', u.nick, 'with ' + (v ? v.nick : to));
    if (v) io.to(to).emit('pm-gone', { id: socket.id, nick: u.nick, reason: 'ended' });
  });

  on('pm', ({ to, text }) => {
    const u = users.get(socket.id), v = users.get(to);
    if (!u || !v || typeof text !== 'string' || v.blocked.has(socket.id)) return;
    if (!pairs.has(key(socket.id, to))) return socket.emit('err', 'Send a private chat request first.');
    const t = clean(text); if (!t) return;
    const m = { from: socket.id, fromNick: u.nick, to, toNick: v.nick, text: t, ts: Date.now() };
    socket.emit('pm', m); io.to(to).emit('pm', m);
    keep(socket.id, to, u.nick, t);
  });

  // ---- voice / video calls (WebRTC signalling only; media goes peer-to-peer) ----
  const okPair = (a, b) => { const u = users.get(a), v = users.get(b);
    return !!(u && v && a !== b && pairs.has(key(a, b)) && !v.blocked.has(a) && !u.blocked.has(b)); };

  on('call-invite', ({ to, video }) => {
    if (!okPair(socket.id, to)) return socket.emit('err', 'Accept a private chat first.');
    const u = users.get(socket.id), v = users.get(to);
    if (u.call || v.call) return socket.emit('err', 'Someone is already on a call.');
    io.to(to).emit('call-invite', { id: socket.id, nick: u.nick, video: !!video });
  });

  on('call-answer', ({ to, ok }) => {
    if (!okPair(socket.id, to)) return;
    const u = users.get(socket.id), v = users.get(to);
    if (ok) {
      if (u.call || v.call) return socket.emit('call-end', { id: to });
      u.call = to; v.call = socket.id; log('call_start', u.nick, 'with ' + v.nick);
    }
    io.to(to).emit('call-answer', { id: socket.id, ok: !!ok });
  });

  on('signal', ({ to, data }) => {
    const u = users.get(socket.id);
    if (u && u.call === to && data && typeof data === 'object' && JSON.stringify(data).length < 20000) io.to(to).emit('signal', { from: socket.id, data });
  });

  on('call-end', to => {
    if (!okPair(socket.id, to)) return;
    const u = users.get(socket.id), v = users.get(to);
    if (u.call === to) { u.call = null; v.call = null; log('call_end', u.nick, 'with ' + v.nick); }
    io.to(to).emit('call-end', { id: socket.id });
  });

  // ---- typing indicator ("Ravi is typing…") ----
  on('typing', ({ to, typing }) => {
    if (!okPair(socket.id, to)) return;
    const u = users.get(socket.id), now = Date.now(); u.tstate = u.tstate || {};
    if (typing) { if (now - (u.tstate[to] || 0) < 1200) return; u.tstate[to] = now; }   // repeats while typing: at most one notice per 1.2 s
    else delete u.tstate[to];                                                            // "stopped typing" always goes through, so the next "typing" is instant
    io.to(to).emit('typing', { from: socket.id, on: !!typing });
  });

  // ---- private file sharing: relayed in memory only, never stored on the server ----
  const keep = (a, b, nick, text) => { const pk = key(a, b), h = pmHist.get(pk) || []; h.push({ nick, text, ts: Date.now() }); if (h.length > 10) h.shift(); pmHist.set(pk, h); };
  const MAGIC = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/gif': [0x47, 0x49, 0x46, 0x38], 'application/pdf': [0x25, 0x50, 0x44, 0x46] };
  on('file', ({ to, name, mime, data, dl } = {}, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    const u = users.get(socket.id), v = users.get(to);
    if (!u || !v || !okPair(socket.id, to)) return ack({ ok: false, err: 'Accept a private chat first.' });
    if (!Buffer.isBuffer(data) || data.length > 3e6) return ack({ ok: false, err: 'File must be under 3 MB.' });
    if (Date.now() - (u.lastFile || 0) < 5000) return ack({ ok: false, err: 'Please wait a few seconds between files.' });
    const sig = MAGIC[mime];
    const webp = mime === 'image/webp' && data.slice(0, 4).toString() === 'RIFF' && data.slice(8, 12).toString() === 'WEBP';
    if (!webp && !(sig && sig.every((b, i) => data[i] === b))) return ack({ ok: false, err: 'Only JPG, PNG, GIF, WebP images and PDF files are allowed.' });
    const allow = dl === true;   // the sender decides whether the other person may download this file
    if (!allow && mime === 'application/pdf') return ack({ ok: false, err: 'A PDF cannot be shown view-only. Tick "Let them save my files" to send it.' });
    u.lastFile = Date.now();
    const f = String(name || 'file').replace(/[^\w.\- ]/g, '').slice(0, 60) || 'file';
    log('file', u.nick, `to ${v.nick}: ${f} ${mime} ${data.length}B ${allow ? 'download allowed' : 'view-only'}`);
    io.to(to).emit('file', { from: socket.id, fromNick: u.nick, name: f, mime, data, dl: allow, ts: Date.now() });
    keep(socket.id, to, u.nick, `[file: ${f}, ${mime}, ${allow ? 'download allowed' : 'view-only'}]`);
    ack({ ok: true, name: f, dl: allow });
  });

  on('report', ({ id, reason }) => {
    const u = users.get(socket.id), v = users.get(id); if (!u || !v) return;
    if (!sec.rate('rep:' + ip, 5, 600e3)) return socket.emit('err', 'Too many reports. Please wait a few minutes.');
    let ev = (history[v.room] || []).filter(m => m.id === id).slice(-5).map(m => `${new Date(m.ts).toISOString()} ${m.nick}: ${m.text}`).join('\n');
    const ph = pmHist.get(key(socket.id, id));   // if they have a private chat open, include its last messages as evidence
    if (ph) ev += '\n--- PRIVATE CHAT (last messages, included because this chat was reported) ---\n' + ph.map(m => `${new Date(m.ts).toISOString()} ${m.nick}: ${m.text}`).join('\n');
    ev = ev.slice(0, 4000);
    q('INSERT INTO reports (at, by_nick, against_nick, against_ip, room, reason, evidence, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [new Date().toISOString(), u.nick, v.nick, v.ip, v.room, String(reason || '').slice(0, 200), ev, 'open']);
    log('report', u.nick, `against ${v.nick}`);
    socket.emit('system-private', 'Report received. Thank you.');
  });

  on('disconnect', reason => {
    const u = users.get(socket.id); if (!u) return;
    // The connection dropped (phone switched apps, network change, tab frozen): keep the person for a short while instead of throwing them out.
    if (['transport close', 'transport error', 'ping timeout'].includes(reason) && !bans.has(u.ip)) {
      u.away = true; if (u.room) push(u.room);
      clearTimeout(u.grace); u.grace = setTimeout(() => finalize(socket.id), GRACE_MS); return;
    }
    finalize(socket.id);   // left on purpose, removed by a moderator, or the server is stopping
  });

  // The browser came back in time: same session as before, nothing was lost.
  if (socket.recovered) {
    const u = users.get(socket.id);
    if (u) { clearTimeout(u.grace); u.away = false; log('reconnected', u.nick, ip); if (u.room) push(u.room); socket.emit('recovered', { room: u.room }); }
    else socket.emit('session-lost');
  }
});

process.on('unhandledRejection', e => console.error('Unhandled rejection:', e && e.message));
process.on('uncaughtException', e => { console.error('Fatal error:', e && e.stack); process.exit(1); });   // the host restarts the app

const DAYS = parseInt(process.env.RETENTION_DAYS) || 180;
init().then(async () => {
  (await q('SELECT ip FROM bans')).forEach(b => bans.add(b.ip));
  purge(DAYS); setInterval(() => purge(DAYS), 864e5);
  server.listen(process.env.PORT || 3000, () => console.log('LocalChat running'));
}).catch(e => { console.error('Database setup failed:', e.message); process.exit(1); });
