const $ = id => document.getElementById(id);
const socket = io();
const blocked = new Set(JSON.parse(localStorage.getItem('blocked') || '[]'));
const allowed = new Map();
let me = {}, room = '', users = [];
let flt = JSON.parse(localStorage.getItem('flt') || '{}');

fetch('/rooms').then(r => r.json()).then(list => {
  $('room').innerHTML = list.map(r => `<option>${r}</option>`).join('');
  const saved = localStorage.getItem('nick'); if (saved) $('nick').value = saved;
});

$('enter').onclick = () => socket.emit('join', { nick: $('nick').value, adult: $('adult').checked, room: $('room').value, age: $('age').value, gender: $('gender').value });
socket.on('err', t => { $('error').textContent = t; if ($('app').style.display === 'grid') addSys(t); });

socket.on('joined', d => {
  me = { id: socket.id, nick: $('nick').value.trim() }; localStorage.setItem('nick', me.nick);
  room = d.room; $('login').style.display = 'none'; $('app').style.display = 'grid';
  $('title').textContent = room; $('log').innerHTML = '';
  d.history.forEach(addMsg); document.querySelectorAll('aside').forEach(a => a.classList.remove('show'));
  markRoom();
});

function time(ts) { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
function push(el) { const l = $('log'), near = l.scrollHeight - l.scrollTop - l.clientHeight < 80; l.appendChild(el); if (near) l.scrollTop = l.scrollHeight; }
function addMsg(m) {
  if (blocked.has(m.nick)) return;
  const d = document.createElement('div'), mine = m.id === socket.id;
  d.className = 'm' + (mine ? ' me' : '');
  const b = document.createElement('b'); b.textContent = m.nick;
  if (!mine) b.onclick = e => openMenu(e, m.id, m.nick);
  const t = document.createElement('span'); t.textContent = m.text;
  const tm = document.createElement('time'); tm.textContent = time(m.ts);
  d.append(b, t, tm); push(d);
}
function addSys(t) { const d = document.createElement('div'); d.className = 'sys'; d.textContent = t; push(d); }
socket.on('msg', m => addMsg(m));
socket.on('system', addSys); socket.on('system-private', addSys);

socket.on('counts', c => { window.counts = c; renderRooms(); });
function renderRooms() {
  const c = window.counts || {};
  $('roomlist').innerHTML = '';
  Object.keys(c).forEach(r => {
    const b = document.createElement('button'); b.className = 'room' + (r === room ? ' on' : '');
    b.innerHTML = `<span></span><small>${c[r]}</small>`; b.firstChild.textContent = r;
    b.onclick = () => socket.emit('switch', r); $('roomlist').appendChild(b);
  });
}
// room-specific buttons in the header (Marketplace / Properties / Plan a trip)
const TOOLS = { 'Local Buy & Sell': ['Marketplace', () => Market.open('item')], 'Real Estate': ['Properties', () => Market.open('property')], 'Travel Group': ['Plan a trip', () => Market.trip()] };
function markRoom() {
  renderRooms(); const t = TOOLS[room], box = $('roomtools'); box.innerHTML = '';
  if (t) { const b = document.createElement('button'); b.type = 'button'; b.textContent = t[0]; b.onclick = t[1]; box.append(b); }
}

socket.on('users', list => { users = list; renderUsers(); });
// ---------- filter people by gender / age ----------
const fltCount = () => [flt.g, flt.min, flt.max].filter(Boolean).length;
const passes = u => (!flt.g || u.gender === flt.g) && (!flt.min || u.age >= +flt.min) && (!flt.max || u.age <= +flt.max);
function renderUsers() {
  const all = users.filter(u => u.id !== socket.id && !blocked.has(u.nick)), list = all.filter(passes);
  $('pcount').textContent = fltCount() ? `People here (${list.length} of ${all.length} match)` : `People here (${users.length})`;
  $('userlist').innerHTML = '';
  list.forEach(u => {
    const b = document.createElement('button'), sm = document.createElement('small');
    b.className = 'user'; b.append(u.nick); sm.textContent = [(u.gender || '')[0], u.age].filter(Boolean).join(' · '); b.append(sm);
    b.onclick = e => openMenu(e, u.id, u.nick); $('userlist').appendChild(b);
  });
  if (!list.length && fltCount()) { const p = document.createElement('p'); p.className = 'small'; p.textContent = 'Nobody here matches your filter.'; $('userlist').appendChild(p); }
}
function syncFilter() {
  $('fg').value = flt.g || ''; $('fmin').value = flt.min || ''; $('fmax').value = flt.max || '';
  const n = fltCount(); $('filterbtn').textContent = n ? `Filter (${n})` : 'Filter'; $('filterbtn').classList.toggle('on', n > 0);
}
function saveFilter() { localStorage.setItem('flt', JSON.stringify(flt)); syncFilter(); renderUsers(); }
$('filterbtn').onclick = e => { e.stopPropagation(); $('menu').style.display = 'none'; $('fpanel').style.display = $('fpanel').style.display === 'block' ? 'none' : 'block'; };
$('fpanel').onclick = e => e.stopPropagation();
$('fg').onchange = () => { flt.g = $('fg').value; saveFilter(); };
$('fmin').oninput = () => { flt.min = $('fmin').value; saveFilter(); };
$('fmax').oninput = () => { flt.max = $('fmax').value; saveFilter(); };
$('freset').onclick = () => { flt = {}; saveFilter(); };
$('fclose').onclick = () => $('fpanel').style.display = 'none';
syncFilter();

function openMenu(e, id, nick) {
  e.stopPropagation(); const m = $('menu'); m.innerHTML = '';
  const add = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { m.style.display = 'none'; fn(); }; m.appendChild(b); };
  add('Message privately', () => {
    document.querySelectorAll('aside').forEach(a => a.classList.remove('show'));
    if (allowed.has(id)) openWin(id, nick, false);
    else { socket.emit('pm-request', { to: id }); openWin(id, nick, true); }
  });
  add('Block', () => { blocked.add(nick); socket.emit('block', id); localStorage.setItem('blocked', JSON.stringify([...blocked])); closeWin(id); renderUsers(); addSys(`${nick} blocked`); });
  add('Report', () => { const reason = prompt('What happened?') || ''; socket.emit('report', { id, reason }); });
  m.style.display = 'block'; m.style.left = Math.min(e.clientX, innerWidth - 190) + 'px'; m.style.top = Math.min(e.clientY, innerHeight - 140) + 'px';
}
document.addEventListener('click', () => { $('menu').style.display = 'none'; $('fpanel').style.display = 'none'; });

$('form').onsubmit = e => { e.preventDefault(); const v = $('msg').value.trim(); if (!v) return; socket.emit('msg', v); $('msg').value = ''; };
socket.on('pm-request', r => {
  if (blocked.has(r.nick)) return;
  const d = document.createElement('div'); d.className = 'req';
  const btn = (label, ok) => { const b = document.createElement('button'); b.textContent = label;
    b.onclick = () => { socket.emit('pm-reply', { to: r.id, ok }); d.remove(); }; return b; };
  d.append(`${r.nick} wants to chat privately `, btn('Accept', true), btn('Decline', false));
  $('reqs').appendChild(d);
});
socket.on('pm-declined', p => { closeWin(p.id); addSys(`${p.nick} declined your private chat request.`); });
socket.on('pm-accepted', p => { allowed.set(p.id, p.nick); openWin(p.id, p.nick, false); });
socket.on('pm-gone', p => { allowed.delete(p.id); const w = wins.get(p.id); if (w) endWin(w, `${p.nick} left the chat.`); });

// ---------- private chat popup windows (messages, files, voice and video calls all live here) ----------
const wins = new Map();
const mkEl = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
function winPush(w, el, incoming) {
  const l = w.log, near = l.scrollHeight - l.scrollTop - l.clientHeight < 80; l.appendChild(el); if (near) l.scrollTop = l.scrollHeight;
  if (incoming && w.el.classList.contains('min')) { w.unread++; refreshWin(w); }
}
function refreshWin(w) { w.title.textContent = w.nick + (w.unread ? ` (${w.unread})` : ''); w.el.classList.toggle('new', w.unread > 0); }
function toggleMin(w, min) {
  min = min === undefined ? !w.el.classList.contains('min') : min; w.el.classList.toggle('min', min);
  if (!min) { w.unread = 0; refreshWin(w); w.log.scrollTop = w.log.scrollHeight; if (!w.input.disabled) w.input.focus(); }
}
function setWinState(w, pending, ended, note) {
  w.pending = pending; w.ended = ended; const off = pending || ended;
  w.input.disabled = off; Object.values(w.btn).forEach(b => b.disabled = off);
  w.status.textContent = note || (pending ? 'waiting for them to accept…' : ended ? 'left the chat' : 'private chat');
  w.input.placeholder = pending ? 'Waiting for them to accept…' : ended ? 'This chat has ended' : `Message ${w.nick}`;
}
function winSys(id, t) { const w = wins.get(id); if (w) winPush(w, mkEl('div', 'sys', t)); else addSys(t); }
function endWin(w, text) { setWinState(w, false, true); winPush(w, mkEl('div', 'sys', text)); }
function layoutWins() { document.documentElement.style.setProperty('--pwr', Math.min(Math.max(0, wins.size * 320 - 200), innerWidth * 0.45) + 'px'); }
function closeWin(id) { const w = wins.get(id); if (w) { w.el.remove(); wins.delete(id); layoutWins(); } }
function openWin(id, nick, pending, quiet) {
  let w = wins.get(id);
  if (w) { if (!pending && w.pending) setWinState(w, false, false); if (!quiet) toggleMin(w, false); return w; }
  const el = mkEl('div', 'pw'), head = mkEl('div', 'pwh'), tw = mkEl('div', 'pwt'), title = mkEl('b', '', nick), status = mkEl('small');
  const log = mkEl('div', 'pwlog'), form = mkEl('form', 'pwf'), input = mkEl('input'), file = mkEl('input');
  w = { id, nick, el, title, status, log, input, unread: 0, btn: {}, pending: false, ended: false }; const W = w;
  const btn = (key, label, fn, cls) => { const b = mkEl('button', cls || '', label); b.type = 'button'; b.onclick = e => { e.stopPropagation(); fn(); }; W.btn[key] = b; return b; };
  const acts = mkEl('span', 'pwa');
  acts.append(btn('voice', 'Voice', () => startCall(false, W)), btn('video', 'Video', () => startCall(true, W)));
  const bMin = mkEl('button', '', '–'), bX = mkEl('button', '', '×'); bMin.type = bX.type = 'button'; bMin.title = 'Minimise'; bX.title = 'Close';
  bMin.onclick = e => { e.stopPropagation(); toggleMin(W); }; bX.onclick = e => { e.stopPropagation(); closeWin(id); };
  acts.append(bMin, bX); tw.append(title, status); head.append(tw, acts); head.onclick = () => toggleMin(W);
  log.setAttribute('aria-live', 'polite');
  input.type = 'text'; input.maxLength = 300; input.autocomplete = 'off';
  file.type = 'file'; file.hidden = true; file.accept = 'image/jpeg,image/png,image/gif,image/webp,application/pdf';
  const send = mkEl('button', '', 'Send'); W.btn.send = send;
  form.append(input, btn('attach', 'Attach', () => file.click(), 'att'), file, send);
  form.onsubmit = e => { e.preventDefault(); const v = input.value.trim(); if (!v || W.pending || W.ended) return; socket.emit('pm', { to: id, text: v }); input.value = ''; };
  file.onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f || W.pending || W.ended) return;
    if (f.size > 3e6) return winSys(id, 'File must be under 3 MB.');
    socket.emit('file', { to: id, name: f.name, mime: f.type, data: await f.arrayBuffer() }, res => {
      if (!res || !res.ok) return winSys(id, res ? res.err : 'Could not send file.');
      winFile(W, { name: res.name, mime: f.type, ts: Date.now() }, f, true);
    });
  };
  el.append(head, log, form); $('pmwins').appendChild(el); wins.set(id, w); layoutWins();
  setWinState(w, !!pending, false); refreshWin(w);
  if (quiet) el.classList.add('min'); else input.disabled || input.focus();
  return w;
}
function winFile(w, m, blob, mine) {
  const url = URL.createObjectURL(blob), d = mkEl('div', 'm' + (mine ? ' me' : '')), img = m.mime.startsWith('image/');
  if (img) { const i = document.createElement('img'); i.src = url; i.alt = m.name; if (!mine) { i.className = 'blur'; i.onclick = () => i.classList.remove('blur'); } d.append(i); }
  const a = document.createElement('a'); a.href = url; a.download = m.name; a.textContent = m.name; d.append(a, mkEl('time', '', time(m.ts) + (img && !mine ? ' · tap the image to reveal' : '')));
  winPush(w, d, !mine);
}
socket.on('pm', m => {
  const mine = m.from === socket.id, id = mine ? m.to : m.from, nick = mine ? m.toNick : m.fromNick;
  if (!mine && blocked.has(m.fromNick)) return;
  const w = wins.get(id) || openWin(id, nick, false, true); allowed.set(id, nick);
  const d = mkEl('div', 'm' + (mine ? ' me' : '')); d.append(mkEl('span', '', m.text), mkEl('time', '', time(m.ts))); winPush(w, d, !mine);
});
$('hide').onchange = e => socket.emit('hide', e.target.checked);
// ---------- voice / video calls ----------
let call = null, iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
fetch('/ice').then(r => r.json()).then(s => iceServers = s).catch(() => {});
const media = v => navigator.mediaDevices.getUserMedia({ audio: true, video: v ? { facingMode: 'user' } : false });

function showCall(label, video) {
  $('callui').style.display = 'block'; $('callname').textContent = label;
  $('local').srcObject = call.stream; $('local').style.display = video ? 'block' : 'none';
  $('ccam').style.display = video ? '' : 'none'; $('cmute').textContent = 'Mute'; $('ccam').textContent = 'Camera off';
}
function mkPeer(id, stream) {
  const pc = new RTCPeerConnection({ iceServers });
  stream.getTracks().forEach(t => pc.addTrack(t, stream));
  pc.onicecandidate = e => e.candidate && socket.emit('signal', { to: id, data: { ice: e.candidate } });
  pc.ontrack = e => { $('remote').srcObject = e.streams[0]; };
  pc.onconnectionstatechange = () => {
    if (!call || call.pc !== pc) return;
    if (pc.connectionState === 'connected') $('callname').textContent = call.nick;
    if (pc.connectionState === 'failed') { winSys(call.id, 'Call could not connect. Your network may need a TURN relay.'); endCall(true); }
  };
  return pc;
}
function cleanup() {
  if (!call) return;
  if (call.pc) call.pc.close();
  call.stream.getTracks().forEach(t => t.stop());
  call = null; $('callui').style.display = 'none'; $('remote').srcObject = null; $('local').srcObject = null;
}
function endCall(notify) { if (!call) return; if (notify) socket.emit('call-end', call.id); cleanup(); }

async function startCall(video, w) {
  if (call || !w || w.pending || w.ended) return;
  try {
    const stream = await media(video);
    call = { id: w.id, nick: w.nick, video, stream, ice: [] };
    showCall(`Calling ${w.nick}…`, video);
    socket.emit('call-invite', { to: w.id, video });
  } catch { winSys(w.id, 'Allow microphone' + (video ? ' and camera' : '') + ' access in your browser to make calls.'); }
}
socket.on('call-invite', r => {
  if (blocked.has(r.nick) || call) return socket.emit('call-answer', { to: r.id, ok: false });
  const d = document.createElement('div'); d.className = 'req'; d.dataset.call = r.id;
  const btn = (label, yes) => { const b = document.createElement('button'); b.textContent = label;
    b.onclick = () => yes ? acceptCall(r, d) : (socket.emit('call-answer', { to: r.id, ok: false }), d.remove()); return b; };
  d.append(`${r.nick} is calling (${r.video ? 'video' : 'voice'}) `, btn('Answer', true), btn('Decline', false));
  $('reqs').appendChild(d);
});
async function acceptCall(r, d) {
  d.remove();
  if (call) return socket.emit('call-answer', { to: r.id, ok: false });
  try {
    const stream = await media(r.video);
    call = { id: r.id, nick: r.nick, video: r.video, stream, ice: [] };
    call.pc = mkPeer(r.id, stream); showCall(r.nick, r.video);
    socket.emit('call-answer', { to: r.id, ok: true });
  } catch { socket.emit('call-answer', { to: r.id, ok: false }); winSys(r.id, 'Allow microphone/camera access to take calls.'); }
}
socket.on('call-answer', async p => {
  if (!call || call.id !== p.id || call.pc) return;
  if (!p.ok) { winSys(call.id, `${call.nick} declined the call.`); return cleanup(); }
  call.pc = mkPeer(p.id, call.stream);
  const o = await call.pc.createOffer(); await call.pc.setLocalDescription(o);
  socket.emit('signal', { to: p.id, data: { sdp: call.pc.localDescription } });
});
socket.on('signal', async ({ from, data }) => {
  if (!call || call.id !== from || !call.pc) return;
  const pc = call.pc;
  try {
    if (data.sdp) {
      await pc.setRemoteDescription(data.sdp);
      for (const c of call.ice) await pc.addIceCandidate(c); call.ice = [];
      if (data.sdp.type === 'offer') { const a = await pc.createAnswer(); await pc.setLocalDescription(a); socket.emit('signal', { to: from, data: { sdp: pc.localDescription } }); }
    } else if (data.ice) pc.remoteDescription ? await pc.addIceCandidate(data.ice) : call.ice.push(data.ice);
  } catch (e) { console.error(e); }
});
socket.on('call-end', p => {
  document.querySelectorAll('.req').forEach(el => { if (el.dataset.call === p.id) el.remove(); });
  if (call && call.id === p.id) { winSys(call.id, `Call with ${call.nick} ended.`); cleanup(); }
});
$('cend').onclick = () => endCall(true);
$('cmute').onclick = () => { const t = call.stream.getAudioTracks()[0]; t.enabled = !t.enabled; $('cmute').textContent = t.enabled ? 'Mute' : 'Unmute'; };
$('ccam').onclick = () => { const t = call.stream.getVideoTracks()[0]; if (!t) return; t.enabled = !t.enabled; $('ccam').textContent = t.enabled ? 'Camera off' : 'Camera on'; };
$('crep').onclick = () => { if (!call) return; const reason = prompt('What happened?') || ''; socket.emit('report', { id: call.id, reason: 'CALL: ' + reason }); };

// ---------- announcements, disconnects ----------
socket.on('file', m => {
  if (blocked.has(m.fromNick)) return;
  const w = wins.get(m.from) || openWin(m.from, m.fromNick, false, true);
  winFile(w, m, new Blob([m.data], { type: m.mime }), false);
});
socket.on('announce', t => addSys('Announcement: ' + t));
socket.on('disconnect', () => {
  if (call) cleanup(); [...wins.keys()].forEach(closeWin); $('fpanel').style.display = 'none'; if (window.Market) Market.close();
  $('app').style.display = 'none'; $('login').style.display = 'block'; $('error').textContent = 'You were disconnected. Please join again.';
});
$('tr').onclick = () => $('rooms').classList.toggle('show');
$('tu').onclick = () => $('people').classList.toggle('show');
$('nick').addEventListener('keydown', e => { if (e.key === 'Enter') $('enter').click(); });
