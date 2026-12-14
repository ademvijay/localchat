// Client for Local Buy & Sell, Real Estate and Travel Group. Loaded after the main script in index.html (uses its `socket`, `$` and `addSys`).
(() => {
  'use strict';
  // ---------------------------------------------------------------- helpers
  const h = (tag, props, ...kids) => {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') e.className = v; else if (k.startsWith('on')) e[k] = v;
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    });
    e.append(...kids.flat().filter(k => k != null && k !== false));
    return e;
  };
  const call = (ev, p) => new Promise(res => {
    const t = setTimeout(() => res({ ok: false, err: 'No response. Check your connection and try again.' }), 25000);
    socket.emit(ev, p || {}, r => { clearTimeout(t); res(r || { ok: false, err: 'No response.' }); });
  });
  const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
  const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
  const msg = (t, err) => h('div', { class: 'mkmsg' + (err ? ' err' : ''), role: err ? 'alert' : 'status' }, t);
  const when = v => v ? new Date(v).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const label = (t, f) => h('label', { for: f }, t);
  const STATUS = {
    awaiting_payment: 'Not paid yet', payment_submitted: 'Payment received — we are verifying it', paid: 'Paid — we will coordinate the handover',
    settled: 'Completed', cancelled: 'Cancelled', pending: 'Waiting for approval', active: 'Live', sold: 'Sold', removed: 'Removed',
    new: 'Request received', grouped: 'Added to a group', contacted: 'We have contacted you', closed: 'Closed'
  };
  const ITEM_CATS = ['Electronics', 'Furniture', 'Vehicles', 'Fashion', 'Books', 'Home appliances', 'Other'];
  const PROP_TYPES = ['Apartment', 'House / Villa', 'Plot / Land', 'Commercial', 'PG / Hostel'];
  const DEALS = ['Rent', 'Sale', 'PG'], FURN = ['Unfurnished', 'Semi-furnished', 'Fully furnished'], BHKS = ['1', '2', '3', '4+'], CONDS = ['New', 'Like new', 'Used'];
  const perMonth = l => (l.meta && (l.meta.deal === 'Rent' || l.meta.deal === 'PG')) ? ' / month' : '';

  // ---------------------------------------------------------------- shell
  let shell, dlg, titleEl, tabsEl, bodyEl, kind = 'item', tab = 'browse', isOpen = false;
  const TABS = {
    item: [['browse', 'Browse'], ['sell', 'Sell'], ['orders', 'My orders']],
    property: [['browse', 'Browse'], ['sell', 'Post property'], ['saved', 'Saved']],
    trip: [['plan', 'Plan a trip'], ['mine', 'My trips']]
  };
  const TITLES = { item: 'Local Buy & Sell', property: 'Real Estate', trip: 'Travel Group' };
  function ensure() {
    if (shell) return;
    titleEl = h('b'); tabsEl = h('div', { class: 'mktabs' }); bodyEl = h('div', { class: 'mkb' });
    shell = h('div', { id: 'mk', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Marketplace' },
      h('div', { class: 'mkh' }, titleEl, tabsEl, h('button', { class: 'mkx', type: 'button', onclick: close }, 'Close')), bodyEl);
    dlg = h('div', { class: 'mkd', onclick: e => { if (e.target === dlg) dlg.style.display = 'none'; } });
    document.body.append(shell, dlg);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (dlg.style.display === 'block') dlg.style.display = 'none'; else close(); } });
  }
  function close() { if (!shell) return; shell.style.display = 'none'; dlg.style.display = 'none'; isOpen = false; }
  function launch(k, t) {
    ensure(); kind = k; isOpen = true; titleEl.textContent = TITLES[k]; shell.style.display = 'flex'; show(t || TABS[k][0][0]);
  }
  async function show(t) {
    tab = t; tabsEl.replaceChildren(...TABS[kind].map(([k, l]) => h('button', { type: 'button', class: k === t ? 'on' : '', onclick: () => show(k) }, l)));
    bodyEl.replaceChildren(h('p', { class: 'small' }, 'Loading…'));
    try { const el = await VIEWS[kind][t](); if (tab === t && isOpen) bodyEl.replaceChildren(el); }
    catch (e) { console.error(e); bodyEl.replaceChildren(msg('Something went wrong. Please try again.', true)); }
    bodyEl.scrollTop = 0;
  }

  // ---------------------------------------------------------------- browse
  const FILTERS = {
    item: [['q', 'Search', 'text'], ['category', 'Category', 'select', ITEM_CATS], ['city', 'City', 'text'], ['min', 'Min ₹', 'number'], ['max', 'Max ₹', 'number']],
    property: [['deal', 'Rent / Sale / PG', 'select', DEALS], ['category', 'Property type', 'select', PROP_TYPES], ['bhk', 'BHK', 'select', BHKS], ['furnished', 'Furnishing', 'select', FURN],
      ['city', 'City', 'text'], ['q', 'Search', 'text'], ['min', 'Min ₹', 'number'], ['max', 'Max ₹', 'number']]
  };
  const filt = { item: {}, property: {} };
  const thumb = l => { const m = l.media.find(x => x.mime.startsWith('image/')); return m ? h('img', { src: '/media/' + m.id, alt: l.title, loading: 'lazy' }) : h('div', { class: 'mkph' }, 'No photo'); };
  const card = l => h('button', { type: 'button', class: 'mkc', onclick: () => detail(l) }, thumb(l),
    h('div', { class: 'mkc-b' }, h('b', {}, inr(l.price) + perMonth(l)), h('span', {}, l.title),
      h('small', {}, [l.meta.locality, l.city, kind === 'property' ? [l.meta.bhk && l.meta.bhk + ' BHK', l.category].filter(Boolean).join(' ') : l.category].filter(Boolean).join(' · ')),
      l.media.some(m => m.mime.startsWith('video/')) ? h('small', {}, 'Has video') : null));

  function browse(ids) {
    const f = filt[kind], grid = h('div', { class: 'mkgrid' }), root = h('div');
    async function load() {
      grid.replaceChildren(h('p', { class: 'small' }, 'Loading…'));
      const r = await call('listings', { kind, filters: ids ? {} : f, ids });
      if (!r.ok) return grid.replaceChildren(msg(r.err, true));
      grid.replaceChildren(...(r.listings.length ? r.listings.map(card) : [h('p', { class: 'small' }, ids ? 'Nothing saved yet. Open a property and tap Save.' : 'No listings match. Try different filters.')]));
    }
    if (!ids) {
      const form = h('form', { class: 'mkf', onsubmit: e => { e.preventDefault(); load(); } });
      FILTERS[kind].forEach(([k, lab, type, opts]) => {
        const el = type === 'select'
          ? h('select', { 'aria-label': lab, onchange: () => { f[k] = el.value; load(); } }, h('option', { value: '' }, lab), ...opts.map(o => h('option', { value: o, selected: f[k] === o }, o)))
          : h('input', { type, placeholder: lab, 'aria-label': lab, value: f[k] || '', oninput: () => { f[k] = el.value; } });
        form.append(el);
      });
      form.append(h('button', { class: 'btn pri' }, 'Search'));
      root.append(form);
    }
    root.append(h('p', { class: 'small' }, 'Phone numbers are never shown. Contact goes through the LocalChat team. Never share OTPs or bank details, and pay only through LocalChat. LocalChat is not responsible for fraud between users.'), grid);
    load(); return root;
  }

  function detail(l) {
    const out = h('div');
    const saved = store.get('saved', []);
    const buy = h('button', { class: 'btn pri', type: 'button' }, `Buy for ${inr(l.price)}`);
    buy.onclick = async () => {
      buy.disabled = true; const r = await call('order-create', { listingId: l.id }); buy.disabled = false;
      if (!r.ok) return out.replaceChildren(msg(r.err, true));
      store.set('orderRefs', [r.order.ref, ...store.get('orderRefs', [])].slice(0, 30)); buy.remove(); payPanel(out, r);
    };
    const ask = h('button', { class: 'btn pri', type: 'button', onclick: () => enquiry(l, out) }, 'I am interested');
    const save = h('button', { class: 'btn', type: 'button' }, saved.includes(l.id) ? 'Saved ✓' : 'Save');
    save.onclick = () => { const s = store.get('saved', []), i = s.indexOf(l.id); i < 0 ? s.push(l.id) : s.splice(i, 1); store.set('saved', s); save.textContent = i < 0 ? 'Saved ✓' : 'Save'; };
    const rep = h('button', { class: 'btn warn', type: 'button', onclick: async () => {
      const reason = prompt('What is wrong with this listing?'); if (reason === null) return;
      const r = await call('listing-report', { id: l.id, reason }); out.replaceChildren(msg(r.ok ? 'Thanks, we will review this listing.' : r.err, !r.ok));
    } }, 'Report');
    const facts = kind === 'property'
      ? [l.meta.deal, l.category, l.meta.bhk && l.meta.bhk + ' BHK', l.meta.furnished, l.meta.area && l.meta.area + ' sq ft', l.meta.locality]
      : [l.category, l.meta.condition];
    dlg.replaceChildren(h('div', {},
      h('div', { class: 'mkrow' }, h('h2', { style: 'margin:0' }, l.title), h('button', { class: 'btn', type: 'button', onclick: () => { dlg.style.display = 'none'; } }, 'Close')),
      h('p', {}, h('b', { style: 'font-size:1.3rem' }, inr(l.price) + perMonth(l)), ' ', l.city),
      h('div', {}, ...facts.filter(Boolean).map(x => h('span', { class: 'badge' }, x))),
      h('div', { class: 'mkmedia' }, ...l.media.map(m => m.mime.startsWith('video/')
        ? h('video', { src: '/media/' + m.id, controls: true, preload: 'metadata', playsinline: true })
        : h('img', { src: '/media/' + m.id, alt: l.title }))),
      h('p', {}, l.descr || ''), h('p', { class: 'small' }, `Posted by ${l.poster} · registered seller · ${when(l.at)}`),
      out, h('div', { class: 'mkchips' }, l.mine ? h('span', { class: 'badge' }, 'Your listing') : (kind === 'item' ? buy : ask), kind === 'property' ? save : null, rep)));
    dlg.style.display = 'block';
  }

  function payPanel(area, r) {
    const utr = h('input', { type: 'text', inputmode: 'numeric', maxlength: 14, placeholder: '12-digit UTR / transaction ID', id: 'mk-utr' }), out = h('div');
    const go = h('button', { class: 'btn pri', type: 'button' }, 'I have paid');
    go.onclick = async () => {
      go.disabled = true; const x = await call('order-utr', { ref: r.order.ref, utr: utr.value }); go.disabled = false;
      out.replaceChildren(msg(x.ok ? 'Thank you! We will verify your payment and update you here. Track it in "My orders".' : x.err, !x.ok));
      if (x.ok) go.remove();
    };
    area.replaceChildren(h('div', { class: 'mkcard' }, h('h3', {}, `Pay ${inr(r.order.amount)}`),
      h('p', { class: 'small' }, `Order ${r.order.ref}. Pay to the LocalChat UPI ID below (not to the seller). The seller is paid after your purchase is confirmed.`),
      h('div', { class: 'mkpay' }, r.upi.qr ? h('img', { src: r.upi.qr, alt: 'UPI QR code' }) : null,
        h('div', {}, h('p', {}, h('b', {}, r.upi.id), ` (${r.upi.name})`), h('p', { class: 'small' }, `Amount ${inr(r.order.amount)} · Note: LocalChat ${r.order.ref}`),
          h('a', { class: 'btn pri', href: r.upi.link }, 'Pay with UPI app'))),
      label('After paying, enter the UTR / reference number from your UPI app', 'mk-utr'), utr, h('p', {}, go), out));
  }

  function enquiry(l, area) {
    const phone = h('input', { type: 'text', inputmode: 'numeric', maxlength: 14, placeholder: 'Your mobile (optional — only our team sees it)', id: 'mk-ph' });
    const note = h('textarea', { maxlength: 300, placeholder: 'Message (optional)', id: 'mk-note' }), out = h('div');
    const go = h('button', { class: 'btn pri', type: 'button' }, 'Send enquiry');
    go.onclick = async () => {
      go.disabled = true; const r = await call('enquiry', { listingId: l.id, phone: phone.value, message: note.value }); go.disabled = false;
      out.replaceChildren(msg(r.ok ? 'Sent! Our team will connect you with the owner. Numbers are never shared in chat.' : r.err, !r.ok)); if (r.ok) go.remove();
    };
    area.replaceChildren(h('div', { class: 'mkcard' }, h('h3', {}, 'Enquire about this listing'), label('Mobile number', 'mk-ph'), phone, label('Message', 'mk-note'), note, h('p', {}, go), out));
  }

  // ---------------------------------------------------------------- selling / posting (registered sellers only)
  async function sellView() {
    const key = localStorage.getItem('posterKey');
    if (!key) return regView();
    const r = await call('poster-login', { key });
    if (!r.ok) { localStorage.removeItem('posterKey'); return regView(r.err); }
    if (r.status !== 'approved') return waitView(r.status, key);
    return composer(r.name, key);
  }
  function keyBox(key) {
    return h('div', { class: 'mkmsg' }, 'Your seller key — save it somewhere safe. You need it to log in on another phone or browser: ', h('br'), h('b', { style: 'word-break:break-all;user-select:all' }, key));
  }
  function waitView(status, key) {
    const t = { pending: 'Your registration is with the LocalChat team. You can post once it is approved. Check back soon.',
      rejected: 'Your registration was not approved. Please contact the LocalChat team.', suspended: 'Your seller account is suspended. Please contact the LocalChat team.' }[status] || 'Your account is not active.';
    return h('div', { class: 'mkcard' }, h('h3', {}, 'Seller registration'), msg(t, status !== 'pending'), keyBox(key),
      h('p', {}, h('button', { class: 'btn', type: 'button', onclick: () => show(tab) }, 'Check again')));
  }
  function regView(err) {
    const f = {}, out = h('div', {}, err ? msg(err, true) : null);
    const inp = (id, ph, extra) => (f[id] = h('input', { type: 'text', id: 'rg-' + id, placeholder: ph, maxlength: 60, autocomplete: 'off', ...extra }));
    const agree = h('input', { type: 'checkbox', id: 'rg-agree' });
    const go = h('button', { class: 'btn pri', type: 'button' }, 'Register');
    go.onclick = async () => {
      if (!agree.checked) return out.replaceChildren(msg('Please tick the box to continue.', true));
      go.disabled = true;
      const r = await call('poster-register', { name: f.name.value, phone: f.phone.value, city: f.city.value, upi: f.upi.value }); go.disabled = false;
      if (!r.ok) return out.replaceChildren(msg(r.err, true));
      localStorage.setItem('posterKey', r.key); show(tab);
    };
    const kf = h('input', { type: 'text', id: 'rg-key', placeholder: 'Paste your seller key', maxlength: 40 });
    const login = h('button', { class: 'btn', type: 'button', onclick: async () => {
      const r = await call('poster-login', { key: kf.value.trim() });
      if (!r.ok) return out.replaceChildren(msg(r.err, true)); localStorage.setItem('posterKey', kf.value.trim()); show(tab);
    } }, 'Log in');
    return h('div', {},
      h('div', { class: 'mkcard' }, h('h3', {}, kind === 'item' ? 'Register as a seller' : 'Register to post properties'),
        h('p', { class: 'small' }, kind === 'item'
          ? 'Sellers register once. Buyers pay through LocalChat and we pay you after the sale (a small commission applies). Your phone number is never shown in chat.'
          : 'Owners and agents register once. Interested people contact you through the LocalChat team, so your phone number is never shown in chat.'),
        label('Your name', 'rg-name'), inp('name', 'Full name'), label('Mobile number (private — only the LocalChat team sees it)', 'rg-phone'), inp('phone', '10-digit mobile', { inputmode: 'numeric', maxlength: 14 }),
        label('City', 'rg-city'), inp('city', 'e.g. Hyderabad'), label('UPI ID for payouts (needed to receive sale money)', 'rg-upi'), inp('upi', 'name@bank (optional for property)'),
        h('label', { class: 'check', for: 'rg-agree', style: 'font-weight:400' }, agree, 'I agree to post only genuine listings and understand that LocalChat may remove listings or suspend accounts.'),
        h('p', {}, go), out),
      h('div', { class: 'mkcard' }, h('h3', {}, 'Already registered?'), kf, h('p', {}, login)));
  }

  // downscale photos in the browser so each upload is small (~100-300 KB)
  async function shrink(file) {
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) throw new Error(`Could not read "${file.name}". Use a JPG or PNG photo.`);
    let blob;
    for (const dim of [1280, 960, 720]) {
      const s = Math.min(1, dim / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      for (const q of [0.78, 0.62, 0.48]) { blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q)); if (blob && blob.size <= 350e3) return blob; }
    }
    if (blob && blob.size <= 590e3) return blob;
    throw new Error(`"${file.name}" is too large. Try another photo.`);
  }
  const checkVideo = file => new Promise((res, rej) => {
    if (file.size > 5e6) return rej(new Error('Video must be under 5 MB. Record a short clip (about 15 seconds).'));
    const v = document.createElement('video'); v.preload = 'metadata';
    v.onloadedmetadata = () => { URL.revokeObjectURL(v.src); v.duration > 20 ? rej(new Error('Video must be 20 seconds or shorter.')) : res(file); };
    v.onerror = () => rej(new Error('This video format is not supported. Please use an MP4 video.'));
    v.src = URL.createObjectURL(file);
  });
  async function upload(key, blob) {
    const r = await fetch('/market/upload', { method: 'POST', headers: { 'x-poster-key': key, 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Upload failed.'); return j.id;
  }

  function composer(name, key) {
    const isItem = kind === 'item', F = {}, status = h('div'), root = h('div');
    const field = (id, lab, el) => { F[id] = el; el.id = 'cp-' + id; return [label(lab, 'cp-' + id), el]; };
    const sel = (opts, blank) => h('select', {}, blank ? h('option', { value: '' }, blank) : null, ...opts.map(o => h('option', { value: o }, o)));
    const txt = (ph, extra) => h('input', { type: 'text', placeholder: ph, maxlength: 80, autocomplete: 'off', ...extra });
    let imgs = [], vid = null;
    const thumbs = h('div', { class: 'mkthumbs' }), picker = h('input', { type: 'file', accept: 'image/*', multiple: true, id: 'cp-img' }), vpick = h('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime', id: 'cp-vid' });
    const drawThumbs = () => thumbs.replaceChildren(...imgs.map(f => h('img', { src: URL.createObjectURL(f), alt: '' })), vid ? h('video', { src: URL.createObjectURL(vid), muted: true }) : null);
    picker.onchange = () => { imgs = [...imgs, ...picker.files].slice(0, 4); picker.value = ''; drawThumbs(); };
    vpick.onchange = async () => { const f = vpick.files[0]; vpick.value = ''; if (!f) return; try { vid = await checkVideo(f); status.replaceChildren(); } catch (e) { vid = null; status.replaceChildren(msg(e.message, true)); } drawThumbs(); };

    const form = h('div', { class: 'mkcard' }, h('h3', {}, isItem ? 'Sell an item' : 'Post a property'), h('p', { class: 'small' }, `Logged in as ${name}. New listings are checked by the LocalChat team before they go live. Do not put phone numbers or links in the text — they are removed automatically.`),
      ...field('title', 'Title', txt(isItem ? 'e.g. Samsung 43 inch TV' : 'e.g. 2BHK flat near Metro')),
      ...(isItem
        ? [...field('category', 'Category', sel(ITEM_CATS, 'Choose…')), ...field('condition', 'Condition', sel(CONDS))]
        : [...field('deal', 'Listing for', sel(DEALS)), ...field('category', 'Property type', sel(PROP_TYPES, 'Choose…')), ...field('bhk', 'BHK', sel(BHKS, 'Not applicable')),
           ...field('furnished', 'Furnishing', sel(FURN, 'Not stated')), ...field('area', 'Area (sq ft)', txt('e.g. 1100', { inputmode: 'numeric', maxlength: 6 })), ...field('locality', 'Locality / area', txt('e.g. Ameerpet'))]),
      ...field('price', isItem ? 'Price (₹)' : 'Price (₹) — monthly rent, or total price for sale', txt('e.g. 18000', { inputmode: 'numeric', maxlength: 10 })),
      ...field('city', 'City', txt('e.g. Hyderabad')), ...field('descr', 'Description', h('textarea', { maxlength: 600, placeholder: 'Condition, features, why you are selling…' })),
      label('Photos (1 to 4, resized automatically)', 'cp-img'), picker, label('Video (optional, MP4, up to 20 seconds / 5 MB)', 'cp-vid'), vpick, thumbs);
    const go = h('button', { class: 'btn pri', type: 'button' }, 'Submit for approval');
    go.onclick = async () => {
      go.disabled = true; const say = (t, e) => status.replaceChildren(msg(t, e));
      try {
        if (!imgs.length) throw new Error('Add at least one photo.');
        const ids = []; for (const f of imgs) { say(`Uploading photo ${ids.length + 1} of ${imgs.length}…`); ids.push(await upload(key, await shrink(f))); }
        if (vid) { say('Uploading video…'); ids.push(await upload(key, vid)); }
        const meta = isItem ? { condition: F.condition.value } : { deal: F.deal.value, bhk: F.bhk.value, furnished: F.furnished.value, area: F.area.value, locality: F.locality.value };
        const r = await call('listing-create', { kind, title: F.title.value, descr: F.descr.value, price: F.price.value, city: F.city.value, category: F.category.value, meta, mediaIds: ids });
        if (!r.ok) throw new Error(r.err);
        say(r.status === 'active' ? 'Your listing is live.' : 'Submitted! It will go live once the LocalChat team approves it.'); imgs = []; vid = null; drawThumbs();
        ['title', 'price', 'descr', 'area', 'locality'].forEach(k => F[k] && (F[k].value = '')); mine.refresh();
      } catch (e) { say(e.message, true); } finally { go.disabled = false; }
    };
    form.append(h('p', {}, go), status);

    const mine = h('div', { class: 'mkcard' }, h('h3', {}, 'Your listings'));
    mine.refresh = async () => {
      const r = await call('listing-mine'); const rows = r.ok ? r.listings.filter(l => l.kind === kind) : [];
      mine.replaceChildren(h('h3', {}, 'Your listings'), ...(rows.length ? rows.map(l => h('div', { class: 'mkrow' },
        h('span', {}, h('b', {}, l.title), ' · ', inr(l.price), ' ', h('span', { class: 'badge' }, STATUS[l.status] || l.status)),
        h('span', {}, ...(l.status === 'active' ? [h('button', { class: 'btn', type: 'button', onclick: async () => { await call('listing-update', { id: l.id, status: 'sold' }); mine.refresh(); } }, 'Mark sold')] : []),
          ...(l.status !== 'removed' && l.status !== 'sold' ? [h('button', { class: 'btn warn', type: 'button', onclick: async () => { if (confirm('Remove this listing?')) { await call('listing-update', { id: l.id, status: 'removed' }); mine.refresh(); } } }, 'Remove')] : []))))
        : [h('p', { class: 'small' }, 'No listings yet.')]));
    };
    mine.refresh(); root.append(form, mine);
    if (isItem) {
      const ord = h('div', { class: 'mkcard' }, h('h3', {}, 'Orders for your items'));
      call('poster-orders').then(r => ord.append(...(r.ok && r.orders.length ? r.orders.map(o => h('div', { class: 'mkrow' }, h('span', {}, h('b', {}, o.title || 'Item'), ' · ', inr(o.amount), ' · you receive ', h('b', {}, inr(o.payout))), h('span', { class: 'badge' }, STATUS[o.status] || o.status)))
        : [h('p', { class: 'small' }, 'No paid orders yet. When a buyer pays, we coordinate the handover and then send you the payout.')])));
      root.append(ord);
    }
    return root;
  }

  // ---------------------------------------------------------------- buyer orders
  async function ordersView() {
    const refs = store.get('orderRefs', []); const r = refs.length ? await call('orders-mine', { refs }) : { ok: true, orders: [] };
    const wrap = h('div', { class: 'mkcard' }, h('h3', {}, 'My orders'));
    if (!r.ok) return wrap.append(msg(r.err, true)), wrap;
    if (!r.orders.length) wrap.append(h('p', { class: 'small' }, 'No orders yet.'));
    r.orders.forEach(o => wrap.append(h('div', { class: 'mkrow' }, h('span', {}, h('b', {}, o.title || 'Item'), ' · ', inr(o.amount), h('br'), h('small', {}, `Order ${o.ref} · ${when(o.at)}`)),
      h('span', { class: 'badge' }, STATUS[o.status] || o.status), o.status === 'awaiting_payment' ? h('small', {}, 'Open the item and press Buy again to pay.') : null)));
    return wrap;
  }

  // ---------------------------------------------------------------- travel group
  function tripPlan() {
    const f = {}, out = h('div'), today = new Date().toISOString().slice(0, 10);
    const fld = (id, lab, el) => { f[id] = el; el.id = 'tp-' + id; return [label(lab, 'tp-' + id), el]; };
    const go = h('button', { class: 'btn pri', type: 'button' }, 'Register my trip');
    go.onclick = async () => {
      go.disabled = true;
      const r = await call('trip-register', { destination: f.destination.value, start_date: f.start.value, end_date: f.end.value, people: f.people.value, budget: f.budget.value, notes: f.notes.value, phone: f.phone.value });
      go.disabled = false; if (!r.ok) return out.replaceChildren(msg(r.err, true));
      store.set('tripRefs', [r.ref, ...store.get('tripRefs', [])].slice(0, 30));
      out.replaceChildren(msg(`Trip registered (ref ${r.ref}). When enough people want the same place, the LocalChat team will plan a group and message you in "My trips".`));
    };
    return h('div', { class: 'mkcard' }, h('h3', {}, 'Plan a group trip'),
      h('p', { class: 'small' }, 'Tell us where you want to go. We combine requests for the same place into one group trip and send you the plan.'),
      ...fld('destination', 'Where do you want to go?', h('input', { type: 'text', maxlength: 60, placeholder: 'e.g. Goa, Manali, Araku Valley' })),
      ...fld('start', 'From (optional)', h('input', { type: 'date', min: today })), ...fld('end', 'To (optional)', h('input', { type: 'date', min: today })),
      ...fld('people', 'How many people are travelling?', h('input', { type: 'number', min: 1, max: 50, value: 1 })),
      ...fld('budget', 'Budget per person (optional)', h('input', { type: 'text', maxlength: 40, placeholder: 'e.g. ₹10,000' })),
      ...fld('notes', 'Anything else? (optional)', h('textarea', { maxlength: 300, placeholder: 'Type of trip, preferences…' })),
      ...fld('phone', 'Mobile number (optional — only the LocalChat team sees it)', h('input', { type: 'text', inputmode: 'numeric', maxlength: 14, placeholder: '10-digit mobile' })),
      h('p', { class: 'small' }, 'We save your nickname, age, gender and this request so the team can plan your trip.'), h('p', {}, go), out);
  }
  async function tripMine() {
    const refs = store.get('tripRefs', []); const r = refs.length ? await call('trips-mine', { refs }) : { ok: true, trips: [] };
    const wrap = h('div', {}); if (!r.ok) return wrap.append(msg(r.err, true)), wrap;
    if (!r.trips.length) wrap.append(h('div', { class: 'mkcard' }, h('p', { class: 'small' }, 'You have not registered a trip yet.')));
    r.trips.forEach(t => wrap.append(h('div', { class: 'mkcard' }, h('h3', {}, t.destination), h('span', { class: 'badge' }, STATUS[t.status] || t.status),
      t.group_name ? h('span', { class: 'badge' }, 'Group: ' + t.group_name) : null,
      h('p', { class: 'small' }, [t.start_date && `${t.start_date}${t.end_date ? ' to ' + t.end_date : ''}`, `${t.people} traveller(s)`, `Ref ${t.ref}`].filter(Boolean).join(' · ')),
      t.admin_note ? msg(t.admin_note) : null)));
    return wrap;
  }

  const VIEWS = {
    item: { browse: () => browse(), sell: sellView, orders: ordersView },
    property: { browse: () => browse(), sell: sellView, saved: () => browse(store.get('saved', [])) },
    trip: { plan: tripPlan, mine: tripMine }
  };

  // ---------------------------------------------------------------- live updates + re-linking after reconnect
  socket.on('order-update', u => {
    addSys(`${u.buyer ? 'Your order' : 'Order'} ${u.ref}${u.title ? ' (' + u.title + ')' : ''}: ${STATUS[u.status] || u.status}`);
    if (isOpen && kind === 'item' && (tab === 'orders' || tab === 'sell')) show(tab);
  });
  socket.on('trip-update', t => {
    addSys(`Trip to ${t.destination}: ${STATUS[t.status] || t.status}${t.group_name ? ' · group ' + t.group_name : ''}${t.admin_note ? ' — ' + t.admin_note : ''}`);
    if (isOpen && kind === 'trip' && tab === 'mine') show('mine');
  });
  socket.on('joined', () => {   // let the server know which orders/trips/seller account belong to this session
    const o = store.get('orderRefs', []), t = store.get('tripRefs', []), k = localStorage.getItem('posterKey');
    if (o.length) call('orders-mine', { refs: o }); if (t.length) call('trips-mine', { refs: t }); if (k) call('poster-login', { key: k });
  });

  // other screens (Jobs & Careers) plug into the same full-screen shell
  const register = (k, def) => { TABS[k] = def.tabs; TITLES[k] = def.title; VIEWS[k] = def.views; };
  window.Market = { open: k => launch(k), trip: () => launch('trip'), close, register, refresh: () => isOpen && show(tab), isOpen: () => isOpen, kind: () => kind, tab: () => tab,
    dialog: () => dlg, render: el => bodyEl.replaceChildren(el), h, call, store, msg, label, inr, when, STATUS, ensure };
})();
