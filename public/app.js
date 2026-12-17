const $ = id => document.getElementById(id);
const socket = io({ reconnectionDelay: 500, reconnectionDelayMax: 3000 });   // retry quickly: phones often drop the connection for a moment

// ---------- staying connected on phones ----------
// Switching to another app (OTP, UPI, WhatsApp...) freezes the page and drops the connection. Instead of sending the person back to the login page we
// (1) keep everything on screen, (2) reconnect quietly (the server keeps their place for a couple of minutes), and (3) if the page itself was reloaded,
// join again automatically with the details saved for this tab.
const SESS_MAX = 30 * 60e3;
let live = null;   // details of this tab's chat session (kept in sessionStorage too, so a reload of the page can join again by itself)
const getSess = () => {
  if (live) return live;
  try { const s = JSON.parse(sessionStorage.getItem('sess') || 'null'); if (s && Date.now() - s.ts < SESS_MAX) return (live = s); } catch { /* ignore */ }
  return null;
};
const putSess = s => { live = { ...s, ts: Date.now() }; sessionStorage.setItem('sess', JSON.stringify(live)); };
const dropSess = () => { live = null; sessionStorage.removeItem('sess'); };
setInterval(() => { if (live && socket.connected) putSess(live); }, 60e3);   // a tab that stays open keeps its session fresh; an abandoned one expires after 30 minutes
let pendingJoin = null, joinedOnce = false;
const netbar = (on, text) => { const b = document.getElementById('netbar'); b.hidden = !on; if (text) b.textContent = text; };
if (getSess()) { document.getElementById('login').style.display = 'none'; netbar(true, 'Reconnecting to your chat…'); }
function rejoin() {
  const s = getSess(); if (!s) return;
  netbar(true, 'Reconnecting to your chat…');
  socket.emit('join', { nick: s.nick, adult: true, room: s.room, age: s.age, gender: s.gender, token: s.token });
}
socket.on('connect', () => {
  if (socket.recovered) return netbar(false);   // same session as before: nothing to redo
  if (getSess()) rejoin();
});
socket.on('recovered', () => netbar(false));
socket.on('session-lost', () => rejoin());
socket.on('token', t => { const s = getSess() || pendingJoin; if (s && t.token) putSess({ ...s, token: t.token }); });
const wake = () => { if (!document.hidden && !socket.connected) socket.connect(); };      // coming back to the tab: do not wait for the next retry
document.addEventListener('visibilitychange', wake); addEventListener('online', wake); addEventListener('pageshow', wake);
// Closing the tab or reloading really leaves the chat (right away), unlike switching to another app, which only pauses the page.
addEventListener('pagehide', e => {
  if (e.persisted) return;   // the browser is keeping the page for the Back button: it may come back alive
  const s = getSess(); if (s && s.token) { try { navigator.sendBeacon('/bye', s.token); } catch { /* best effort */ } }
});
const blocked = new Set(JSON.parse(localStorage.getItem('blocked') || '[]'));
const allowed = new Map();
let me = {}, room = '', users = [];
let flt = JSON.parse(localStorage.getItem('flt') || '{}');

// ---------- alerts: small sound, browser notification and tab title for new messages ----------
const alerts = Object.assign({ sound: true, note: false, room: false }, JSON.parse(localStorage.getItem('alerts') || '{}'));
const baseTitle = document.title; let audio = null, unseen = 0, lastBeep = 0, lastNote = 0, loadingHistory = false;
function unlockAudio() { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume(); } catch { /* no sound support */ } }
['pointerdown', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, unlockAudio, { passive: true }));   // browsers only allow sound after one tap or click on the page
function beep(kind) {
  if (!audio || audio.state !== 'running') return;
  const now = Date.now(); if (now - lastBeep < 700) return; lastBeep = now;
  const t0 = audio.currentTime, tones = kind === 'call' ? [[880, 0], [660, 0.25], [880, 0.5], [660, 0.75]] : [[880, 0], [1175, 0.12]];
  tones.forEach(([f, d]) => {
    const o = audio.createOscillator(), g = audio.createGain(); o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(audio.destination);
    g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.12, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.16);
    o.start(t0 + d); o.stop(t0 + d + 0.18);
  });
}
const away = () => document.hidden || !document.hasFocus();
// kind: 'msg' | 'req' | 'call' | 'room'. Nothing happens if you are already looking at that chat.
function alertMe(kind, nick, w) {
  const bg = away();
  if (kind === 'room' && !bg) return;
  if (!bg && w && !w.el.classList.contains('min')) return;
  if (alerts.sound) beep(kind === 'call' ? 'call' : 'msg');
  if (!bg) return;
  unseen++; document.title = `(${unseen}) ${kind === 'job' ? 'New job match' : 'New message'} · LocalChat`;
  if (alerts.note && 'Notification' in window && Notification.permission === 'granted' && Date.now() - lastNote > 3000) {
    lastNote = Date.now();
    const text = { msg: `New message from ${nick}`, req: `${nick} wants to chat privately`, call: `${nick} is calling you`, room: `New messages in ${room}`, job: `New job for you: ${nick}` }[kind];
    try {   // the notification names the sender but never shows the message itself (lock screens and shared screens)
      const n = new Notification(text, { body: kind === 'job' ? 'Open LocalChat > Jobs to see it.' : 'Open LocalChat to reply.', tag: 'localchat-' + kind + (w ? w.id : '') });
      n.onclick = () => { window.focus(); if (w && wins.has(w.id)) toggleMin(w, false); n.close(); };
    } catch { /* some mobile browsers only allow notifications from a service worker */ }
  }
}
const seenNow = () => { if (!away()) { unseen = 0; document.title = baseTitle; } };
addEventListener('focus', seenNow); document.addEventListener('visibilitychange', seenNow);

fetch('/rooms').then(r => r.json()).then(list => {
  $('room').innerHTML = list.map(r => `<option>${r}</option>`).join('');
  const saved = localStorage.getItem('nick'); if (saved) { $('nick').value = saved; checkNick(); }
});

// ---------- nickname: live "is it free?" check (3 to 15 letters or numbers) ----------
let nickSeq = 0, nickTimer = null;
const nickClean = v => v.replace(/[^\w ]/g, '').replace(/\s+/g, ' ').slice(0, 15);
const nickMsg = (t, cls) => { $('nickmsg').textContent = t; $('nickmsg').className = 'small ' + (cls || ''); };
function showSuggestions(list) {
  const box = $('nicksug'); box.replaceChildren();
  (list || []).forEach(n => { const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = n; b.onclick = () => { $('nick').value = n; checkNick(); }; box.append(b); });
}
function checkNick() {
  const v = nickClean($('nick').value); if ($('nick').value !== v) $('nick').value = v;
  const seq = ++nickSeq; showSuggestions([]);
  if (!v.trim()) return nickMsg('Use 3 to 15 letters or numbers.');
  if (v.replace(/[ _]/g, '').length < 3) return nickMsg('Nickname must be at least 3 letters or numbers.', 'bad');
  nickMsg('Checking…');
  socket.emit('nick-check', { nick: v }, r => {
    if (seq !== nickSeq) return;   // an older answer arriving late
    if (r && r.ok) nickMsg('✓ This nickname is available.', 'good');
    else { nickMsg('✗ ' + (r ? r.err : 'Could not check the nickname.'), 'bad'); showSuggestions(r && r.suggestions); }
  });
}
$('nick').addEventListener('input', () => {
  const v = nickClean($('nick').value); if ($('nick').value !== v) $('nick').value = v;   // unwanted characters disappear as you type
  clearTimeout(nickTimer); nickTimer = setTimeout(checkNick, 350);                          // the availability check waits until you pause
});

$('enter').onclick = () => {
  const n = nickClean($('nick').value).trim();
  if (n.replace(/[ _]/g, '').length < 3) { $('error').textContent = 'Nickname must be at least 3 letters or numbers.'; return $('nick').focus(); }
  $('error').textContent = '';
  pendingJoin = { nick: n, adult: $('adult').checked, room: $('room').value, age: parseInt($('age').value) || 0, gender: $('gender').value };
  socket.emit('join', pendingJoin);
};
socket.on('err', t => {
  $('error').textContent = t; if (/already present/.test(t)) checkNick();
  if ($('app').style.display === 'grid') addSys(t);
  else if (getSess()) { dropSess(); netbar(false); $('login').style.display = 'block'; }   // automatic rejoin failed: show the login page with the reason
});

// ---------- caution banner ----------
$('tips').onclick = () => { const l = $('tiplist'); l.hidden = !l.hidden; $('tips').setAttribute('aria-expanded', String(!l.hidden)); };
$('cx').onclick = () => { $('caution').style.display = 'none'; sessionStorage.setItem('chide', '1'); };   // hidden for this visit only; always shown on the login page

socket.on('joined', d => {
  const prev = me && me.id, s0 = pendingJoin || getSess() || {};
  me = { id: socket.id, nick: s0.nick || nickClean($('nick').value).trim() }; localStorage.setItem('nick', me.nick);
  putSess({ nick: me.nick, adult: true, age: s0.age, gender: s0.gender, room: d.room, token: d.token }); pendingJoin = null; netbar(false);
  if (prev && prev !== socket.id) {   // we came back with a NEW connection id: old private chats and calls are gone
    if (call) cleanup(); allowed.clear();
    wins.forEach(w => { if (!w.ended) endWin(w, 'The connection was interrupted, so this private chat ended. Send a new request to continue.'); });
  }
  joinedOnce = true;
  room = d.room; $('login').style.display = 'none'; $('app').style.display = 'grid';
  $('cx').hidden = false; if (sessionStorage.getItem('chide')) $('caution').style.display = 'none';
  $('title').textContent = room; $('log').innerHTML = '';
  loadingHistory = true; d.history.forEach(addMsg); loadingHistory = false; document.querySelectorAll('aside').forEach(a => a.classList.remove('show'));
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
  if (!mine && !loadingHistory && alerts.room) alertMe('room', m.nick);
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
const TOOLS = { 'Local Buy & Sell': ['Marketplace', () => Market.open('item')], 'Real Estate': ['Properties', () => Market.open('property')], 'Travel Group': ['Plan a trip', () => Market.trip()], 'Jobs & Careers': ['Jobs', () => Market.open('jobs')] };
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
    b.className = 'user' + (u.away ? ' away' : ''); b.append(u.nick); sm.textContent = [u.away ? 'away' : '', (u.gender || '')[0], u.age].filter(Boolean).join(' · '); b.append(sm);
    b.onclick = e => openMenu(e, u.id, u.nick); $('userlist').appendChild(b);
  });
  if (!list.length && fltCount()) { const p = document.createElement('p'); p.className = 'small'; p.textContent = 'Nobody here matches your filter.'; $('userlist').appendChild(p); }
}
function syncFilter() {
  $('fg').value = flt.g || ''; $('fmin').value = flt.min || ''; $('fmax').value = flt.max || '';
  const n = fltCount(); $('filterbtn').textContent = n ? `Filter (${n})` : 'Filter'; $('filterbtn').classList.toggle('on', n > 0);
}
function saveFilter() { localStorage.setItem('flt', JSON.stringify(flt)); syncFilter(); renderUsers(); }
$('filterbtn').onclick = e => { e.stopPropagation(); $('menu').style.display = 'none'; $('apanel').style.display = 'none'; $('fpanel').style.display = $('fpanel').style.display === 'block' ? 'none' : 'block'; };
$('fpanel').onclick = e => e.stopPropagation();
$('fg').onchange = () => { flt.g = $('fg').value; saveFilter(); };
$('fmin').oninput = () => { flt.min = $('fmin').value; saveFilter(); };
$('fmax').oninput = () => { flt.max = $('fmax').value; saveFilter(); };
$('freset').onclick = () => { flt = {}; saveFilter(); };
$('fclose').onclick = () => $('fpanel').style.display = 'none';
syncFilter();

// ---------- alerts panel ----------
function syncAlerts() { $('a-sound').checked = alerts.sound; $('a-note').checked = alerts.note && 'Notification' in window && Notification.permission === 'granted'; $('a-room').checked = alerts.room; }
const saveAlerts = () => { localStorage.setItem('alerts', JSON.stringify(alerts)); syncAlerts(); };
$('alertbtn').onclick = e => { e.stopPropagation(); $('menu').style.display = 'none'; $('fpanel').style.display = 'none'; $('apanel').style.display = $('apanel').style.display === 'block' ? 'none' : 'block'; };
$('apanel').onclick = e => e.stopPropagation();
$('a-sound').onchange = e => { alerts.sound = e.target.checked; if (alerts.sound) unlockAudio(); saveAlerts(); };
$('a-room').onchange = e => { alerts.room = e.target.checked; saveAlerts(); };
$('a-note').onchange = async e => {
  if (!e.target.checked) { alerts.note = false; return saveAlerts(); }
  if (!('Notification' in window)) { alerts.note = false; $('a-msg').textContent = 'This browser does not support notifications.'; return saveAlerts(); }
  const p = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  alerts.note = p === 'granted';
  $('a-msg').textContent = alerts.note ? 'Notifications are on. They show who wrote to you, never the message.' : 'Notifications are blocked. Allow them for this site in your browser settings.';
  saveAlerts();
};
$('a-test').onclick = () => { unlockAudio(); lastBeep = 0; beep('msg'); };
syncAlerts();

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
document.addEventListener('click', () => { $('menu').style.display = 'none'; $('fpanel').style.display = 'none'; $('apanel').style.display = 'none'; });

$('form').onsubmit = e => { e.preventDefault(); const v = $('msg').value.trim(); if (!v) return; socket.emit('msg', v); $('msg').value = ''; };
socket.on('pm-request', r => {
  if (blocked.has(r.nick)) return;
  const d = document.createElement('div'); d.className = 'req'; d.dataset.pm = r.id;
  const btn = (label, ok) => { const b = document.createElement('button'); b.textContent = label;
    b.onclick = () => { socket.emit('pm-reply', { to: r.id, ok }); d.remove(); }; return b; };
  d.append(`${r.nick} wants to chat privately `, btn('Accept', true), btn('Decline', false));
  $('reqs').appendChild(d); alertMe('req', r.nick);
});
socket.on('pm-cancelled', p => document.querySelectorAll('.req').forEach(el => { if (el.dataset.pm === p.id) el.remove(); }));
socket.on('pm-declined', p => { closeWin(p.id); addSys(`${p.nick} declined your private chat request.`); });
socket.on('pm-failed', p => { const w = wins.get(p.id); if (w && w.pending && !p.keep) closeWin(p.id); addSys(p.err); });   // request refused by the server (e.g. too many chats open)
socket.on('pm-accepted', p => { allowed.set(p.id, p.nick); openWin(p.id, p.nick, false); });
socket.on('pm-gone', p => {   // the other person left, or ended the chat: it is over for both of you and needs a new request
  allowed.delete(p.id); const w = wins.get(p.id);
  if (w) endWin(w, (p.reason === 'ended' ? `${p.nick} ended the chat.` : `${p.nick} left the chat.`) + ' Send a new request if you want to chat again.');
  if (call && call.id === p.id) cleanup();
});

// ---------- private chat popup windows (messages, files, typing, voice and video calls all live here) ----------
const wins = new Map();
const mkEl = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
function winPush(w, el, incoming) {
  const l = w.log, near = l.scrollHeight - l.scrollTop - l.clientHeight < 80; l.appendChild(el); if (near) l.scrollTop = l.scrollHeight;
  if (incoming && w.el.classList.contains('min')) { w.unread++; refreshWin(w); }
}
function refreshWin(w) { w.title.textContent = w.nick + (w.unread ? ` (${w.unread})` : ''); w.el.classList.toggle('new', w.unread > 0); }
// Popups float over the page and never change the size of the main chat. On a desktop only as many stay open as fit; the oldest fold into small tabs.
function arrange(focus) {
  const list = [...wins.values()], isMin = x => x.el.classList.contains('min');
  if (innerWidth <= 760) { if (focus && !isMin(focus)) list.forEach(x => { if (x !== focus) x.el.classList.add('min'); }); return; }
  const need = () => list.reduce((n, x) => n + (isMin(x) ? 150 : 310) + 10, 0), open = list.filter(x => x !== focus && !isMin(x));
  while (need() > innerWidth - 24 - 230 && open.length) open.shift().el.classList.add('min');   // 230 = the Rooms column: popups stay over the chat area, not over the room list
}
function toggleMin(w, min) {
  min = min === undefined ? !w.el.classList.contains('min') : min; w.el.classList.toggle('min', min);
  if (!min) { w.unread = 0; refreshWin(w); arrange(w); w.log.scrollTop = w.log.scrollHeight; if (!w.input.disabled) w.input.focus(); }
}
function setTyping(w, on) {
  clearTimeout(w.tt); w.typingEl.textContent = on ? `${w.nick} is typing…` : ''; w.status.textContent = on ? 'typing…' : w.base;
  if (on) w.tt = setTimeout(() => setTyping(w, false), 4500);   // safety net if the "stopped typing" message is lost
}
function setWinState(w, pending, ended, note) {
  w.pending = pending; w.ended = ended; const off = pending || ended;
  w.input.disabled = off; Object.values(w.btn).forEach(b => b.disabled = off); w.chk.disabled = off;
  w.base = note || (pending ? 'waiting for them to accept…' : ended ? 'chat ended' : 'private chat'); w.status.textContent = w.base;
  w.input.placeholder = pending ? 'Waiting for them to accept…' : ended ? 'This chat has ended' : `Message ${w.nick}`;
  if (off) setTyping(w, false);
}
function winSys(id, t) { const w = wins.get(id); if (w) winPush(w, mkEl('div', 'sys', t)); else addSys(t); }
function endWin(w, text) { setWinState(w, false, true); winPush(w, mkEl('div', 'sys', text)); }
function closeWin(id) { const w = wins.get(id); if (w) { clearTimeout(w.tt); w.el.remove(); wins.delete(id); } }
// The x button ENDS the private chat for both people (it is not just "hide"). Talking again needs a new request. Use the "–" button to hide it.
function endChat(w) {
  if (call && call.id === w.id) endCall(false);
  if (!w.ended) socket.emit('pm-end', { to: w.id });
  allowed.delete(w.id); closeWin(w.id);
}
function openWin(id, nick, pending, quiet) {
  let w = wins.get(id);
  if (w) {
    if (w.ended) { setWinState(w, !!pending, false); winPush(w, mkEl('div', 'sys', 'New private chat started.')); }   // asked again after the chat was ended
    else if (!pending && w.pending) setWinState(w, false, false);
    if (!quiet) toggleMin(w, false); return w;
  }
  for (const [k, o] of wins) if (o.ended && o.nick === nick) closeWin(k);   // the same person came back with a new session: replace the finished window
  const el = mkEl('div', 'pw'), head = mkEl('div', 'pwh'), tw = mkEl('div', 'pwt'), title = mkEl('b', '', nick), status = mkEl('small');
  const log = mkEl('div', 'pwlog'), typingEl = mkEl('div', 'pwtype'), form = mkEl('form', 'pwf'), input = mkEl('input'), file = mkEl('input');
  const opt = mkEl('label', 'pwopt'), chk = mkEl('input'); chk.type = 'checkbox'; chk.checked = localStorage.getItem('dl') === '1';
  chk.title = 'Off: they can only look at your pictures (no Save button, watermarked). On: they can download your files.';
  opt.append(chk, 'Let them save my files'); chk.onchange = () => localStorage.setItem('dl', chk.checked ? '1' : '0');
  w = { id, nick, el, title, status, log, input, typingEl, chk, unread: 0, btn: {}, pending: false, ended: false, base: '', tt: null }; const W = w;
  const btn = (key, label, fn, cls) => { const b = mkEl('button', cls || '', label); b.type = 'button'; b.onclick = e => { e.stopPropagation(); fn(); }; W.btn[key] = b; return b; };
  const acts = mkEl('span', 'pwa');
  acts.append(btn('voice', 'Voice', () => startCall(false, W), 'cb'), btn('video', 'Video', () => startCall(true, W), 'cb'));
  const bMin = mkEl('button', '', '–'), bX = mkEl('button', '', '×'); bMin.type = bX.type = 'button'; bMin.title = 'Minimise (the chat stays open)'; bX.title = 'End this private chat';
  bMin.onclick = e => { e.stopPropagation(); toggleMin(W); }; bX.onclick = e => { e.stopPropagation(); endChat(W); };
  acts.append(bMin, bX); tw.append(title, status); head.append(tw, acts); head.onclick = () => toggleMin(W);
  log.setAttribute('aria-live', 'polite');
  input.type = 'text'; input.maxLength = 300; input.autocomplete = 'off';
  file.type = 'file'; file.hidden = true; file.accept = 'image/jpeg,image/png,image/gif,image/webp,application/pdf';
  const send = mkEl('button', '', 'Send'); W.btn.send = send;
  form.append(input, btn('attach', 'Attach', () => file.click(), 'att'), file, send);
  // "typing…" is shown to the other person while you type in this box
  let typingOn = false, lastTyp = 0, typTimer = null;
  const stopTyping = () => { clearTimeout(typTimer); if (typingOn) { typingOn = false; socket.emit('typing', { to: id, typing: false }); } };
  input.oninput = () => {
    if (W.pending || W.ended) return; if (!input.value.trim()) return stopTyping();
    if (!typingOn || Date.now() - lastTyp > 1500) { lastTyp = Date.now(); typingOn = true; socket.emit('typing', { to: id, typing: true }); }   // announce at once, then repeat only every 1.5 s
    clearTimeout(typTimer); typTimer = setTimeout(stopTyping, 2500);
  };
  form.onsubmit = e => { e.preventDefault(); const v = input.value.trim(); if (!v || W.pending || W.ended) return; stopTyping(); socket.emit('pm', { to: id, text: v }); input.value = ''; };
  file.onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f || W.pending || W.ended) return;
    if (f.size > 3e6) return winSys(id, 'File must be under 3 MB.');
    const dl = chk.checked;
    if (!dl && f.type === 'application/pdf') return winSys(id, 'A PDF cannot be shown view-only. Tick "Let them save my files" to send it.');
    socket.emit('file', { to: id, name: f.name, mime: f.type, data: await f.arrayBuffer(), dl }, res => {
      if (!res || !res.ok) return winSys(id, res ? res.err : 'Could not send file.');
      winFile(W, { name: res.name, mime: f.type, ts: Date.now(), dl: res.dl }, f, true);
    });
  };
  el.append(head, log, typingEl, form, opt); $('pmwins').appendChild(el); wins.set(id, w);
  setWinState(w, !!pending, false); refreshWin(w);
  if (quiet) el.classList.add('min'); else { arrange(w); input.disabled || input.focus(); }
  return w;
}
// View-only pictures are painted on a canvas with the receiver's nickname across them: there is no Save/Download link and the file URL is discarded.
// Nothing can stop a screenshot, but a watermarked one shows who leaked it.
function viewOnly(blob) {
  const url = URL.createObjectURL(blob), im = new Image(), cv = document.createElement('canvas'); cv.className = 'vo blur';
  im.onload = () => {
    const s = Math.min(1, 1280 / Math.max(im.width, im.height)); cv.width = Math.max(1, Math.round(im.width * s)); cv.height = Math.max(1, Math.round(im.height * s));
    const c = cv.getContext('2d'); c.drawImage(im, 0, 0, cv.width, cv.height);
    c.save(); c.globalAlpha = 0.25; c.fillStyle = '#fff'; c.strokeStyle = '#000'; c.lineWidth = 1; c.font = `bold ${Math.max(14, Math.round(cv.width / 24))}px sans-serif`; c.rotate(-Math.PI / 6);
    const label = `${me.nick} · LocalChat`, step = Math.max(70, cv.width / 6), tw = c.measureText(label).width + step;
    for (let y = -cv.width; y < cv.height * 2; y += step) for (let x = -cv.width; x < cv.width * 2; x += tw) { c.strokeText(label, x, y); c.fillText(label, x, y); }
    c.restore(); URL.revokeObjectURL(url);
  };
  im.onerror = () => URL.revokeObjectURL(url);
  im.src = url; cv.oncontextmenu = e => e.preventDefault(); cv.draggable = false; cv.onclick = () => cv.classList.remove('blur');
  return cv;
}
function winFile(w, m, blob, mine) {
  const d = mkEl('div', 'm' + (mine ? ' me' : '')), img = m.mime.startsWith('image/'), view = !mine && !m.dl && img;
  if (view) {
    d.append(viewOnly(blob), mkEl('div', 'vnote', 'View only: the sender has not allowed saving. Tap the picture to reveal it.'), mkEl('time', '', time(m.ts)));
  } else {
    const url = URL.createObjectURL(blob);
    if (img) { const i = document.createElement('img'); i.src = url; i.alt = m.name; if (!mine) { i.className = 'blur'; i.onclick = () => i.classList.remove('blur'); } d.append(i); }
    const a = document.createElement('a'); a.href = url; a.download = m.name; a.textContent = m.name;
    d.append(a, mkEl('time', '', time(m.ts) + (mine ? (m.dl ? ' · they can save this file' : ' · view only for them') : (img ? ' · tap the image to reveal' : ''))));
  }
  winPush(w, d, !mine);
}
socket.on('pm', m => {
  const mine = m.from === socket.id, id = mine ? m.to : m.from, nick = mine ? m.toNick : m.fromNick;
  if (!mine && blocked.has(m.fromNick)) return;
  const w = wins.get(id) || openWin(id, nick, false, true); allowed.set(id, nick);
  const d = mkEl('div', 'm' + (mine ? ' me' : '')); d.append(mkEl('span', '', m.text), mkEl('time', '', time(m.ts))); winPush(w, d, !mine);
  if (!mine) { setTyping(w, false); alertMe('msg', nick, w); }
});
socket.on('typing', ({ from, on }) => { const w = wins.get(from); if (w && !w.ended && !blocked.has(w.nick)) setTyping(w, !!on); });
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
  $('reqs').appendChild(d); alertMe('call', r.nick);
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
  winFile(w, m, new Blob([m.data], { type: m.mime }), false); setTyping(w, false); alertMe('msg', m.fromNick, w);
});
socket.on('announce', t => addSys('Announcement: ' + t));
function fullReset(msg) {   // really leaving (removed by a moderator, or left on purpose): back to the login page
  dropSess(); joinedOnce = false; netbar(false);
  if (call) cleanup(); [...wins.keys()].forEach(closeWin); allowed.clear(); $('fpanel').style.display = 'none'; $('apanel').style.display = 'none'; if (window.Market) Market.close();
  $('caution').style.display = ''; $('cx').hidden = true; document.title = baseTitle; unseen = 0;
  $('app').style.display = 'none'; $('login').style.display = 'block'; $('error').textContent = msg;
}
socket.on('disconnect', reason => {
  if (reason === 'io server disconnect' || reason === 'io client disconnect') return fullReset('You were disconnected. Please join again.');
  if (joinedOnce) netbar(true, 'Connection lost. Reconnecting… (your chat stays as it is)');   // a network blip or another app: everything stays on screen
});
// on phones the Rooms / People lists open below the header (the header height changes with the banner and wrapped buttons)
const openList = id => { document.documentElement.style.setProperty('--hb', document.querySelector('header').getBoundingClientRect().bottom + 'px'); $(id).classList.toggle('show'); };
$('tr').onclick = () => openList('rooms');
$('tu').onclick = () => openList('people');
$('nick').addEventListener('keydown', e => { if (e.key === 'Enter') $('enter').click(); });
