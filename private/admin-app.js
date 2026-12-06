const $ = id => document.getElementById(id);
const api = async (p, body) => {
  const r = await fetch('/admin/api/' + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Error ' + r.status);
  return r.json();
};
const fmt = v => v ? new Date(v).toLocaleString() : '';
const short = v => String(v || '').slice(0, 60);
let tab = 'live', timer, search = '', logType = '';
const TABS = { live: 'Online now', sessions: 'Login history', reports: 'Reports', logs: 'Activity log', bans: 'Bans',
  orders: 'Orders', listings: 'Listings', sellers: 'Sellers', enquiries: 'Enquiries', trips: 'Trips' };
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const day = v => v ? new Date(v).toLocaleDateString() : '';
// Preview a listing with its photos / video (used before approving)
function preview(l) {
  const d = document.createElement('div'); d.style.cssText = 'position:fixed;inset:0;background:#000a;z-index:30;overflow:auto;padding:20px';
  const c = document.createElement('div'); c.style.cssText = 'max-width:720px;margin:0 auto;background:var(--panel);border-radius:10px;padding:16px';
  const h = document.createElement('h3'); h.textContent = `${l.title} — ${inr(l.price)}`;
  const p = document.createElement('p'); p.textContent = `${l.kind} · ${l.category} · ${l.city} · by ${l.poster || '?'} · ${l.meta}`;
  const t = document.createElement('p'); t.textContent = l.descr || '';
  const m = document.createElement('div'); m.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
  (l.media || []).forEach(x => { const e = document.createElement(x.mime.startsWith('video/') ? 'video' : 'img'); e.src = '/media/' + x.id; if (e.tagName === 'VIDEO') e.controls = true; e.style.cssText = 'max-width:100%;max-height:260px;border-radius:8px'; m.append(e); });
  const x = document.createElement('button'); x.textContent = 'Close'; x.onclick = () => d.remove();
  c.append(h, p, t, m, document.createElement('br'), x); d.append(c); document.body.append(d);
}
Object.entries(TABS).forEach(([k, v]) => { const b = document.createElement('button'); b.id = 't-' + k; b.textContent = v; b.onclick = () => go(k); $('nav').append(b); });

const act = async (path, body, msg) => { if (msg && !confirm(msg)) return; try { await api(path, body); } catch (e) { alert(e.message); } go(tab); };

function table(cols, rows, actions = []) {
  const w = document.createElement('div');
  if (!rows.length) { w.className = 'empty'; w.textContent = 'Nothing to show.'; return w; }
  w.className = 'wrap'; const t = document.createElement('table'), h = t.createTHead().insertRow();
  [...cols.map(c => c[1]), ...(actions.length ? ['Actions'] : [])].forEach(x => { const th = document.createElement('th'); th.textContent = x; h.append(th); });
  const tb = t.createTBody();
  rows.forEach(r => {
    const tr = tb.insertRow();
    cols.forEach(([k, , f]) => tr.insertCell().textContent = f ? f(r[k], r) : (r[k] ?? ''));
    if (actions.length) { const td = tr.insertCell(); actions.forEach(([l, fn, show]) => { if (show && !show(r)) return; const b = document.createElement('button'); b.textContent = l; b.onclick = () => fn(r); td.append(b); }); }
  });
  w.append(t); return w;
}

async function go(k) {
  tab = k; clearInterval(timer);
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.id === 't-' + k));
  const tools = $('tools'); tools.innerHTML = ''; let el;
  try {
    if (k === 'live') {
      const d = await api('live');
      tools.textContent = `${d.length} online`;
      el = table([['nick', 'Nickname'], ['room', 'Room'], ['age', 'Age'], ['gender', 'Gender'], ['ip', 'IP'], ['since', 'Online since', fmt]], d,
        [['Kick', r => act('kick', { id: r.id }, `Kick ${r.nick}?`)],
         ['Ban IP', r => act('ban', { id: r.id, reason: 'Banned by admin' }, `Ban IP ${r.ip}? Anyone sharing this IP will also be blocked.`)]]);
      timer = setInterval(() => go('live'), 8000);
    } else if (k === 'sessions') {
      const s = document.createElement('input'); s.placeholder = 'Search nickname or IP'; s.value = search;
      s.onchange = () => { search = s.value; go('sessions'); };
      const a = document.createElement('a'); a.href = '/admin/api/export.csv'; a.textContent = 'Download CSV';
      tools.append(s, a);
      el = table([['id', '#'], ['nick', 'Nickname'], ['age', 'Age'], ['gender', 'Gender'], ['ip', 'IP'], ['ua', 'Device', short], ['room', 'Room'], ['login_at', 'Login', fmt], ['logout_at', 'Logout', fmt]],
        await api('sessions?q=' + encodeURIComponent(search)));
    } else if (k === 'reports') {
      el = table([['id', '#'], ['at', 'Time', fmt], ['by_nick', 'Reported by'], ['against_nick', 'Against'], ['against_ip', 'IP'], ['room', 'Room'], ['reason', 'Reason', short], ['status', 'Status']],
        await api('reports'),
        [['Evidence', r => alert(r.evidence || 'No evidence saved')],
         ['Ban IP', r => act('ban', { ip: r.against_ip, reason: 'Report #' + r.id }, `Ban IP ${r.against_ip}?`)],
         ['Resolve', r => act('report-status', { id: r.id, status: 'resolved' })]]);
    } else if (k === 'logs') {
      const sel = document.createElement('select');
      ['', 'login', 'logout', 'report', 'kick', 'ban', 'unban', 'file', 'pm_start', 'call_start', 'call_end', 'block', 'broadcast', 'export', 'banned_attempt', 'admin_login', 'admin_login_failed',
        'poster_register', 'poster_approved', 'poster_rejected', 'poster_suspended', 'listing', 'listing_active', 'listing_removed', 'listing_sold',
        'order', 'order_utr', 'order_paid', 'order_settled', 'order_cancelled', 'enquiry', 'trip', 'trip_group']
        .forEach(t => { const o = document.createElement('option'); o.value = t; o.textContent = t || 'All events'; sel.append(o); });
      sel.value = logType; sel.onchange = () => { logType = sel.value; go('logs'); }; tools.append(sel);
      el = table([['at', 'Time', fmt], ['type', 'Event'], ['actor', 'Who'], ['detail', 'Details']], await api('logs?type=' + encodeURIComponent(logType)));
    } else if (k === 'orders') {
      const d = await api('orders'), todo = d.filter(o => o.status === 'payment_submitted').length;
      tools.textContent = `${todo} waiting for you to verify the payment in your bank/UPI app`;
      el = table([['at', 'Time', fmt], ['ref', 'Ref'], ['title', 'Item'], ['buyer_nick', 'Buyer'], ['amount', 'Amount', inr], ['fee', 'Your fee', inr], ['payout', 'Pay seller', inr],
          ['seller', 'Seller'], ['seller_upi', 'Seller UPI'], ['utr', 'Buyer UTR'], ['status', 'Status'], ['payout_ref', 'Payout ref']], d,
        [['Mark paid', r => act('order-status', { id: r.id, status: 'paid' }, `Confirm you received ${inr(r.amount)} (UTR ${r.utr}) in your account?`), r => r.status === 'payment_submitted'],
         ['Settle', r => { const p = prompt(`Paid ${inr(r.payout)} to ${r.seller} (${r.seller_upi || 'no UPI'})? Enter the payout UTR:`); if (p) act('order-status', { id: r.id, status: 'settled', payout_ref: p }); }, r => r.status === 'paid'],
         ['Cancel', r => act('order-status', { id: r.id, status: 'cancelled' }, 'Cancel this order? If the buyer already paid, refund them yourself.'), r => ['awaiting_payment', 'payment_submitted', 'paid'].includes(r.status)]]);
      timer = setInterval(() => go('orders'), 15000);
    } else if (k === 'listings') {
      const d = await api('listings'), todo = d.filter(l => l.status === 'pending').length;
      tools.textContent = `${todo} waiting for approval`;
      el = table([['id', '#'], ['at', 'Posted', fmt], ['kind', 'Type'], ['title', 'Title'], ['price', 'Price', inr], ['city', 'City'], ['poster', 'Seller'], ['media', 'Files', m => m.length], ['status', 'Status']], d,
        [['Preview', preview],
         ['Approve', r => act('listing-status', { id: r.id, status: 'active' }), r => r.status === 'pending'],
         ['Remove', r => act('listing-status', { id: r.id, status: 'removed' }, `Remove "${r.title}"?`), r => r.status !== 'removed']]);
    } else if (k === 'sellers') {
      const d = await api('posters'), todo = d.filter(p => p.status === 'pending').length;
      tools.textContent = `${todo} waiting for approval`;
      el = table([['id', '#'], ['at', 'Registered', fmt], ['name', 'Name'], ['phone', 'Mobile'], ['city', 'City'], ['upi', 'Payout UPI'], ['ip', 'IP'], ['status', 'Status']], d,
        [['Approve', r => act('poster-status', { id: r.id, status: 'approved' }), r => r.status !== 'approved'],
         ['Reject', r => act('poster-status', { id: r.id, status: 'rejected' }, `Reject ${r.name}?`), r => r.status === 'pending'],
         ['Suspend', r => act('poster-status', { id: r.id, status: 'suspended' }, `Suspend ${r.name}? They can no longer post.`), r => r.status === 'approved']]);
    } else if (k === 'enquiries') {
      const d = await api('enquiries');
      tools.textContent = `${d.filter(e => e.status === 'new').length} new`;
      el = table([['at', 'Time', fmt], ['kind', 'Type'], ['title', 'Listing'], ['poster', 'Owner'], ['poster_phone', 'Owner mobile'], ['nick', 'Enquirer'], ['phone', 'Enquirer mobile'], ['message', 'Message', short], ['status', 'Status']], d,
        [['Contacted', r => act('enquiry-status', { id: r.id, status: 'contacted' }), r => r.status === 'new'],
         ['Close', r => act('enquiry-status', { id: r.id, status: 'closed' }), r => r.status !== 'closed']]);
    } else if (k === 'trips') {
      const d = await api('trips'), fresh = d.filter(t => t.status === 'new');
      const by = {}; fresh.forEach(t => { const x = by[t.destination.toLowerCase()] ||= { name: t.destination, ids: [], people: 0 }; x.ids.push(t.id); x.people += t.people; });
      const sel = document.createElement('select');
      Object.values(by).sort((a, b) => b.people - a.people).forEach(x => { const o = document.createElement('option'); o.value = x.name.toLowerCase(); o.textContent = `${x.name} — ${x.ids.length} request(s), ${x.people} people`; sel.append(o); });
      const go1 = document.createElement('button'); go1.textContent = 'Group all new requests for this place';
      go1.onclick = () => {
        const g = by[sel.value]; if (!g) return;
        const name = prompt(`Group name for ${g.name} (${g.people} people):`, `${g.name} group trip`); if (!name) return;
        const note = prompt('Message every traveller will see in the app (dates, price, how you will contact them):', ''); if (note === null) return;
        act('trip-update', { ids: g.ids, status: 'grouped', group_name: name, admin_note: note });
      };
      tools.append(fresh.length ? sel : 'No new trip requests', ...(fresh.length ? [go1] : []));
      el = table([['at', 'Time', fmt], ['nick', 'Nickname'], ['age', 'Age'], ['gender', 'Gender'], ['destination', 'Destination'], ['start_date', 'From'], ['end_date', 'To'], ['people', 'People'],
          ['budget', 'Budget'], ['phone', 'Mobile'], ['notes', 'Notes', short], ['status', 'Status'], ['group_name', 'Group']], d,
        [['Update', r => { const g = prompt('Group name:', r.group_name || ''); if (g === null) return; const n = prompt('Message to this traveller:', r.admin_note || ''); if (n === null) return;
            act('trip-update', { ids: [r.id], status: g ? 'grouped' : r.status, group_name: g, admin_note: n }); }],
         ['Contacted', r => act('trip-update', { ids: [r.id], status: 'contacted' }), r => r.status !== 'contacted' && r.status !== 'closed'],
         ['Close', r => act('trip-update', { ids: [r.id], status: 'closed' }), r => r.status !== 'closed']]);
    } else {
      el = table([['ip', 'IP'], ['reason', 'Reason'], ['at', 'Banned on', fmt]], await api('bans'), [['Unban', r => act('unban', { ip: r.ip }, `Unban ${r.ip}?`)]]);
    }
  } catch (e) { el = document.createElement('div'); el.className = 'empty'; el.textContent = e.message; }
  $('view').replaceChildren(el);
}
$('bcgo').onclick = () => { const t = $('bctext').value.trim(); if (t) act('broadcast', { text: t }, 'Send to ALL online users?').then(() => $('bctext').value = ''); };
go('live');
