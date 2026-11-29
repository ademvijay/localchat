const express = require('express');
const http = require('http');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e5 });
app.use(express.static(__dirname + '/public'));
app.get('/ice', (_, res) => {
  let s; try { s = JSON.parse(process.env.ICE_SERVERS || ''); } catch { s = [{ urls: 'stun:stun.l.google.com:19302' }]; }
  res.json(s);
});
app.get('/health', (_, res) => res.send('ok'));
app.get('/rooms', (_, res) => res.json(ROOMS));

const ROOMS = ['Hyderabad','Vijayawada','Visakhapatnam','Guntur','Rajahmundry','Bengaluru','Chennai','Mumbai','Delhi','Kolkata','Pune',
  'Jobs & Careers','Cricket','Local Buy & Sell','Language Practice','Students'];
const history = Object.fromEntries(ROOMS.map(r => [r, []]));
const users = new Map(); // socket.id -> {nick, room, last}
const BAD = ['fuck','bitch','porn','sex','nude','chut','madarchod','bhenchod']; // extend this list
const clean = t => t.replace(/\s+/g, ' ').trim().slice(0, 300)
  .replace(/https?:\/\/\S+|www\.\S+/gi, '[link removed]')
  .replace(/\b\d{10}\b/g, '[number removed]')
  .replace(new RegExp(BAD.join('|'), 'gi'), m => '*'.repeat(m.length));

const roomUsers = r => [...users].filter(([, u]) => u.room === r).map(([id, u]) => ({ id, nick: u.nick, hidden: u.hidden }));
const counts = () => Object.fromEntries(ROOMS.map(r => [r, roomUsers(r).length]));
const push = r => { io.to(r).emit('users', roomUsers(r).filter(u => !u.hidden)); io.emit('counts', counts()); };
const pairs = new Set(), reqs = new Map();
const key = (a, b) => [a, b].sort().join('|');
const sys = (r, text) => io.to(r).emit('system', text);

function enter(socket, room) {
  const u = users.get(socket.id);
  if (u.room) { socket.leave(u.room); const old = u.room; u.room = null; sys(old, `${u.nick} left`); push(old); }
  u.room = room; socket.join(room);
  socket.emit('joined', { room, history: history[room] });
  sys(room, `${u.nick} joined`); push(room);
}

io.on('connection', socket => {
  socket.on('join', ({ nick, adult, room }) => {
    nick = String(nick || '').replace(/[^\w ]/g, '').trim().slice(0, 15);
    if (!adult) return socket.emit('err', 'You must confirm you are 18 or older.');
    if (nick.length < 3) return socket.emit('err', 'Nickname must be 3-15 letters or numbers.');
    if (BAD.some(b => nick.toLowerCase().includes(b))) return socket.emit('err', 'Choose a different nickname.');
    if ([...users.values()].some(u => u.nick.toLowerCase() === nick.toLowerCase()))
      return socket.emit('err', 'That nickname is taken.');
    users.set(socket.id, { nick, room: null, last: 0, hidden: false, call: null, blocked: new Set() });
    enter(socket, ROOMS.includes(room) ? room : ROOMS[0]);
  });

  socket.on('switch', room => { if (users.has(socket.id) && ROOMS.includes(room)) enter(socket, room); });

  socket.on('msg', text => {
    const u = users.get(socket.id); if (!u || typeof text !== 'string') return;
    const now = Date.now();
    if (now - u.last < 800) return socket.emit('err', 'You are sending messages too fast.');
    u.last = now;
    const t = clean(text); if (!t) return;
    const m = { id: socket.id, nick: u.nick, text: t, ts: now };
    history[u.room].push(m); if (history[u.room].length > 50) history[u.room].shift();
    io.to(u.room).emit('msg', m);
  });

  socket.on('hide', v => { const u = users.get(socket.id); if (u) { u.hidden = !!v; push(u.room); } });

  socket.on('block', id => { const u = users.get(socket.id); if (u && typeof id === 'string') u.blocked.add(id); });

  socket.on('pm-request', ({ to }) => {
    const u = users.get(socket.id), v = users.get(to);
    if (!u || !v || to === socket.id || v.blocked.has(socket.id)) return;
    if (pairs.has(key(socket.id, to))) return socket.emit('pm-accepted', { id: to, nick: v.nick });
    const k = socket.id + '>' + to;
    if (Date.now() - (reqs.get(k) || 0) < 60000) return socket.emit('err', 'Request already sent. Wait a minute before asking again.');
    reqs.set(k, Date.now());
    io.to(to).emit('pm-request', { id: socket.id, nick: u.nick });
  });

  socket.on('pm-reply', ({ to, ok }) => {
    const u = users.get(socket.id), v = users.get(to); if (!u || !v) return;
    if (ok) {
      pairs.add(key(socket.id, to));
      socket.emit('pm-accepted', { id: to, nick: v.nick });
      io.to(to).emit('pm-accepted', { id: socket.id, nick: u.nick });
    } else io.to(to).emit('pm-declined', { id: socket.id, nick: u.nick });
  });

  socket.on('pm', ({ to, text }) => {
    const u = users.get(socket.id), v = users.get(to);
    if (!u || !v || typeof text !== 'string' || v.blocked.has(socket.id)) return;
    if (!pairs.has(key(socket.id, to))) return socket.emit('err', 'Send a private chat request first.');
    const t = clean(text); if (!t) return;
    const m = { from: socket.id, fromNick: u.nick, to, toNick: v.nick, text: t, ts: Date.now() };
    socket.emit('pm', m); io.to(to).emit('pm', m);
  });

  // ---- voice / video calls (WebRTC signalling only; media goes peer-to-peer) ----
  const okPair = (a, b) => { const u = users.get(a), v = users.get(b);
    return !!(u && v && a !== b && pairs.has(key(a, b)) && !v.blocked.has(a) && !u.blocked.has(b)); };

  socket.on('call-invite', ({ to, video }) => {
    if (!okPair(socket.id, to)) return socket.emit('err', 'Accept a private chat first.');
    const u = users.get(socket.id), v = users.get(to);
    if (u.call || v.call) return socket.emit('err', 'Someone is already on a call.');
    io.to(to).emit('call-invite', { id: socket.id, nick: u.nick, video: !!video });
  });

  socket.on('call-answer', ({ to, ok }) => {
    if (!okPair(socket.id, to)) return;
    const u = users.get(socket.id), v = users.get(to);
    if (ok) {
      if (u.call || v.call) return socket.emit('call-end', { id: to });
      u.call = to; v.call = socket.id;
    }
    io.to(to).emit('call-answer', { id: socket.id, ok: !!ok });
  });

  socket.on('signal', ({ to, data }) => {
    const u = users.get(socket.id);
    if (u && u.call === to && data) io.to(to).emit('signal', { from: socket.id, data });
  });

  socket.on('call-end', to => {
    if (!okPair(socket.id, to)) return;
    const u = users.get(socket.id), v = users.get(to);
    if (u.call === to) { u.call = null; v.call = null; }
    io.to(to).emit('call-end', { id: socket.id });
  });

  socket.on('report', ({ id, reason }) => {
    const u = users.get(socket.id), v = users.get(id); if (!u || !v) return;
    const line = JSON.stringify({ at: new Date().toISOString(), by: u.nick, against: v.nick, room: v.room,
      reason: String(reason || '').slice(0, 200), recent: history[v.room].filter(m => m.id === id).slice(-5) });
    fs.appendFile('reports.log', line + '\n', () => {});
    socket.emit('system-private', 'Report received. Thank you.');
  });

  socket.on('disconnect', () => {
    const u = users.get(socket.id); if (!u) return;
    if (u.call) { const o = users.get(u.call); if (o) o.call = null; io.to(u.call).emit('call-end', { id: socket.id }); }
    users.delete(socket.id);
    for (const k of [...pairs]) if (k.split('|').includes(socket.id)) pairs.delete(k);
    for (const k of [...reqs.keys()]) if (k.split('>').includes(socket.id)) reqs.delete(k);
    if (u.room) { sys(u.room, `${u.nick} left`); push(u.room); }
  });
});

server.listen(process.env.PORT || 3000, () => console.log('LocalChat running'));
