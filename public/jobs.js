// Jobs & Careers screens: Find jobs (everyone), My resume (job seekers), Hire talent (recruiters approved by the admin).
// Loaded after market.js, which provides the full-screen shell and helpers.
(() => {
  'use strict';
  if (!window.Market) return;
  const M = Market, { h, call, msg, label, STATUS, when } = M;
  const JOBTYPES = ['Full-time', 'Part-time', 'Internship', 'Contract', 'Work from home'];
  const CATS = ['IT & Software', 'Sales & Marketing', 'Customer Support', 'Accounts & Finance', 'Teaching', 'Healthcare', 'Engineering & Manufacturing', 'Delivery & Logistics', 'Hospitality & Retail', 'Admin & Office', 'Other'];
  Object.assign(STATUS, { approved: 'Live', rejected: 'Not approved', hidden: 'Hidden by the team', filled: 'Filled', accepted: 'Accepted', declined: 'Declined', connected: 'Connected', pending: 'Waiting for approval' });
  const RKEY = 'resumeKey', HKEY = 'recruiterKey';
  const sel = (opts, blank) => h('select', {}, blank != null ? h('option', { value: '' }, blank) : null, ...opts.map(o => h('option', { value: o }, o)));
  const txt = (ph, extra) => h('input', { type: 'text', placeholder: ph, maxlength: 80, autocomplete: 'off', ...extra });
  const chips = list => h('div', { class: 'mkchips' }, ...list.filter(Boolean).map(x => h('span', { class: 'badge' }, x)));
  const daysLeft = d => Math.max(0, Math.ceil((new Date(d) - Date.now()) / 864e5));
  const scamNote = () => h('div', { class: 'mkmsg' }, 'Real employers never ask you to pay. Never pay a fee, deposit or "registration charge" for a job, and never share OTPs or bank details. Report any job that asks for money.');

  // =========================================================== FIND JOBS (everyone)
  const jf = {};
  function jobsBrowse() {
    const grid = h('div', { class: 'mkgrid' }), root = h('div');
    async function load() {
      grid.replaceChildren(h('p', { class: 'small' }, 'Loading…'));
      const r = await call('jobs', { filters: jf });
      if (!r.ok) return grid.replaceChildren(msg(r.err, true));
      grid.replaceChildren(...(r.jobs.length ? r.jobs.map(j => h('button', { type: 'button', class: 'mkc', onclick: () => jobDetail(j) },
        h('div', { class: 'mkc-b' }, h('b', {}, j.title), h('span', {}, j.company), h('small', {}, [j.city, j.jobtype].filter(Boolean).join(' · ')), j.salary ? h('small', {}, j.salary) : null)))
        : [h('p', { class: 'small' }, 'No jobs match. Try different filters, or check back soon.')]));
    }
    const form = h('form', { class: 'mkf', onsubmit: e => { e.preventDefault(); load(); } });
    const add = (k, el) => { el.setAttribute('aria-label', el.placeholder || el.options?.[0]?.text || k); el.value = jf[k] || ''; el[el.tagName === 'SELECT' ? 'onchange' : 'oninput'] = () => { jf[k] = el.value; if (el.tagName === 'SELECT') load(); }; form.append(el); };
    add('q', txt('Job or company')); add('category', sel(CATS, 'Category')); add('city', txt('City')); add('jobtype', sel(JOBTYPES, 'Job type'));
    form.append(h('button', { class: 'btn pri' }, 'Search'));
    root.append(scamNote(), form, grid); load(); return root;
  }
  function jobDetail(j) {
    const out = h('div'), dlg = M.dialog();
    const apply = h('button', { class: 'btn pri', type: 'button' }, 'Apply with my resume');
    apply.onclick = async () => {
      const key = localStorage.getItem(RKEY); if (!key) return out.replaceChildren(msg('Create your resume first: close this and open the "My resume" tab. Once it is approved you can apply here.', true));
      apply.disabled = true; const r = await call('job-apply', { jobId: j.id, key }); apply.disabled = false;
      out.replaceChildren(msg(r.ok ? 'Applied! The recruiter will see your resume. If they want to talk, the LocalChat team will connect you.' : r.err, !r.ok)); if (r.ok) apply.remove();
    };
    const rep = h('button', { class: 'btn warn', type: 'button', onclick: async () => {
      const reason = prompt('What is wrong with this job?'); if (reason === null) return;
      const r = await call('job-report', { id: j.id, kind: 'job', reason }); out.replaceChildren(msg(r.ok ? 'Thanks, we will review this job.' : r.err, !r.ok));
    } }, 'Report');
    dlg.replaceChildren(h('div', {},
      h('div', { class: 'mkrow' }, h('h2', { style: 'margin:0' }, j.title), h('button', { class: 'btn', type: 'button', onclick: () => { dlg.style.display = 'none'; } }, 'Close')),
      h('p', {}, h('b', {}, j.company), ' · ', j.city), chips([j.category, j.jobtype, j.exp && 'Experience: ' + j.exp, j.salary]),
      h('p', {}, j.descr), h('p', { class: 'small' }, `Posted ${when(j.at)}. Contact details are not shown: the LocalChat team connects you.`), scamNote(), out,
      h('div', { class: 'mkchips' }, j.mine ? h('span', { class: 'badge' }, 'Your job') : apply, rep)));
    dlg.style.display = 'block';
  }

  // =========================================================== MY RESUME (job seekers)
  async function resumeView() {
    const key = localStorage.getItem(RKEY);
    if (!key) return resumeForm(null, null);
    const r = await call('resume-mine', { key });
    if (!r.ok) { localStorage.removeItem(RKEY); return resumeForm(null, null, r.err); }
    return resumeStatus(r, key);
  }
  function resumeForm(cur, key0, err) {
    const F = {}; let key = key0, saved = !!cur;
    const fld = (id, lab, el, help) => { F[id] = el; el.id = 'rs-' + id; return [label(lab, 'rs-' + id), el, help ? h('div', { class: 'small' }, help) : null]; };
    const status = h('div', {}, err ? msg(err, true) : null);
    const file = h('input', { type: 'file', accept: 'application/pdf', id: 'rs-file' });
    const share = h('input', { type: 'checkbox', id: 'rs-share' }), consent = h('input', { type: 'checkbox', id: 'rs-consent' }), alertsBox = h('input', { type: 'checkbox', id: 'rs-alerts' });
    share.checked = cur ? cur.shareFile : true; alertsBox.checked = cur ? cur.alerts : true;
    const body = h('div', { class: 'mkcard' }, h('h3', {}, cur ? 'Edit your resume' : 'Post your resume'),
      h('p', { class: 'small' }, 'Recruiters verified by the LocalChat team can see your resume after our team approves it. Your mobile number is never shown to anyone except the LocalChat team. Recruiters can only ask to contact you, and you choose whether to accept.'),
      ...fld('name', 'Your name', txt('Full name', { maxlength: 40 })), ...fld('phone', 'Mobile number (private: only the LocalChat team sees it)', txt('10-digit mobile', { inputmode: 'numeric', maxlength: 14 })),
      ...fld('city', 'City', txt('e.g. Hyderabad', { maxlength: 40 })), ...fld('headline', 'Job you are looking for', txt('e.g. Accountant, Java Developer, Sales Executive')),
      ...fld('skills', 'Skills (separate with commas)', h('textarea', { maxlength: 300, rows: 2, placeholder: 'e.g. Tally, GST, Excel, Communication' })),
      ...fld('exp', 'Years of experience (0 if you are a fresher)', h('input', { type: 'number', min: 0, max: 50, value: 0 })),
      ...fld('education', 'Education', txt('e.g. B.Com, JNTU 2022')), ...fld('jobtype', 'Preferred job type', sel(JOBTYPES, 'Any')),
      ...fld('expected', 'Expected salary (optional)', txt('e.g. ₹20,000 per month', { maxlength: 40 })),
      ...fld('summary', 'About you (optional)', h('textarea', { maxlength: 600, placeholder: 'A few lines about your work and what you are looking for' }), 'Phone numbers, e-mail addresses and links are removed automatically.'),
      label('Resume file (optional PDF, up to 1 MB)', 'rs-file'), file,
      h('div', { class: 'small' }, 'Remove your phone number and e-mail from the PDF before uploading: recruiters will see the file. PDFs with scripts or attachments are refused.'),
      h('label', { class: 'check', for: 'rs-share', style: 'font-weight:400' }, share, 'Let approved recruiters download my resume file'),
      h('label', { class: 'check', for: 'rs-alerts', style: 'font-weight:400' }, alertsBox, 'Alert me when a new job matches my skills'),
      h('label', { class: 'check', for: 'rs-consent', style: 'font-weight:400' }, consent, 'I agree that LocalChat-approved recruiters can see my resume, and that LocalChat keeps it for 60 days unless I delete it earlier.'));
    if (cur) { F.name.value = cur.name; F.phone.value = cur.phone; F.city.value = cur.city; F.headline.value = cur.headline; F.skills.value = cur.skills; F.exp.value = cur.exp; F.education.value = cur.education || ''; F.jobtype.value = cur.jobtype || ''; F.expected.value = cur.expected || ''; F.summary.value = cur.summary || ''; }
    const go = h('button', { class: 'btn pri', type: 'button' }, cur ? 'Save changes and send for approval' : 'Save and send for approval');
    const say = (t, e) => status.replaceChildren(msg(t, e));
    go.onclick = async () => {
      go.disabled = true; say('Saving…');
      try {
        const f = file.files[0]; if (f && (f.type !== 'application/pdf' || f.size > 1e6)) throw new Error('The resume file must be a PDF smaller than 1 MB.');
        const r = await call('resume-save', { key: saved ? key : undefined, name: F.name.value, phone: F.phone.value, city: F.city.value, headline: F.headline.value, skills: F.skills.value, exp: F.exp.value,
          education: F.education.value, summary: F.summary.value, expected: F.expected.value, jobtype: F.jobtype.value, shareFile: share.checked, alerts: alertsBox.checked, consent: consent.checked });
        if (!r.ok) throw new Error(r.err);
        if (r.key) { key = r.key; localStorage.setItem(RKEY, r.key); } saved = true;   // from here on, pressing the button again updates this resume instead of creating another
        if (f) {
          say('Uploading your PDF…');
          const up = await fetch('/jobs/resume-upload', { method: 'POST', headers: { 'x-resume-key': key, 'Content-Type': 'application/pdf' }, body: f });
          const j = await up.json().catch(() => ({})); if (!up.ok) throw new Error((j.error || 'The PDF could not be uploaded.') + ' Your details were saved; fix the file and press the button again.');
        }
        M.refresh();
      } catch (e) { say(e.message, true); } finally { go.disabled = false; }
    };
    body.append(h('p', {}, go), status);
    const login = h('div', { class: 'mkcard' }), kf = h('input', { type: 'text', id: 'rs-key', placeholder: 'Paste your resume key', maxlength: 40 });
    login.append(h('h3', {}, 'Already posted a resume on another phone?'), kf, h('p', {}, h('button', { class: 'btn', type: 'button', onclick: async () => {
      const r = await call('resume-mine', { key: kf.value.trim() }); if (!r.ok) return say(r.err, true); localStorage.setItem(RKEY, kf.value.trim()); M.refresh();
    } }, 'Open my resume')));
    return h('div', {}, body, cur ? null : login);
  }
  function resumeStatus(r, key) {
    const c = r.resume, root = h('div'), out = h('div');
    const act = (label_, fn, cls) => h('button', { class: 'btn ' + (cls || ''), type: 'button', onclick: fn }, label_);
    const note = { pending: 'The LocalChat team is checking your resume. This usually takes a short while.', approved: 'Your resume is live: approved recruiters can see it.',
      rejected: 'Your resume was not approved.', hidden: 'Your resume has been hidden by the LocalChat team.' }[c.status] || '';
    const left = daysLeft(c.expires);
    root.append(h('div', { class: 'mkcard' }, h('h3', {}, c.headline), h('div', {}, h('span', { class: 'badge' }, STATUS[c.status] || c.status), h('span', { class: 'badge' }, left ? `${left} days left` : 'Expired')),
      msg(note + (c.note ? ' Reason: ' + c.note : ''), c.status === 'rejected' || c.status === 'hidden'),
      h('p', { class: 'small' }, `${c.name} · ${c.city} · ${c.exp} yr experience · Skills: ${c.skills}`),
      h('p', { class: 'small' }, c.fileSize ? `Resume file: PDF, ${Math.round(c.fileSize / 1024)} KB (${c.shareFile ? 'recruiters can download it' : 'not shared with recruiters'})` : 'No resume file uploaded.'),
      h('div', { class: 'mkchips' }, act('Edit', () => M.render(resumeForm(c, key)), 'pri'),
        act('Renew for 60 days', async () => { const x = await call('resume-renew', { key }); out.replaceChildren(msg(x.ok ? 'Renewed.' : x.err, !x.ok)); if (x.ok) M.refresh(); }),
        act('Delete my resume', async () => { if (!confirm('Delete your resume and all requests for it? This cannot be undone.')) return; const x = await call('resume-delete', { key }); if (x.ok) { localStorage.removeItem(RKEY); M.refresh(); } else out.replaceChildren(msg(x.err, true)); }, 'warn')),
      out, h('div', { class: 'mkmsg' }, 'Your resume key (save it to manage this resume on another phone): ', h('br'), h('b', { style: 'word-break:break-all;user-select:all' }, key))));
    root.append(matchesCard(c, key));
    const leads = h('div', { class: 'mkcard' }, h('h3', {}, 'Requests and applications'));
    if (!r.leads.length) leads.append(h('p', { class: 'small' }, 'Nothing yet. When a recruiter wants to talk to you, the request appears here and you choose whether to accept.'));
    r.leads.forEach(l => {
      if (l.kind === 'apply') return leads.append(h('div', { class: 'mkrow' }, h('span', {}, `You applied: ${l.job || 'a job'}`), h('span', { class: 'badge' }, l.status === 'connected' ? 'Connected' : l.status === 'closed' ? 'Closed' : 'Sent')));
      const who = `${l.company || 'A recruiter'}${l.recruiter ? ' (' + l.recruiter + ')' : ''}`;
      const right = l.status === 'new'
        ? h('span', {}, act('Accept', async () => { const x = await call('resume-respond', { key, leadId: l.id, accept: true }); out.replaceChildren(msg(x.ok ? 'Accepted. The LocalChat team will connect you.' : x.err, !x.ok)); M.refresh(); }, 'pri'),
          act('Decline', async () => { const x = await call('resume-respond', { key, leadId: l.id, accept: false }); if (!x.ok) out.replaceChildren(msg(x.err, true)); M.refresh(); }))
        : h('span', { class: 'badge' }, l.status === 'accepted' ? 'Accepted: we will connect you' : (STATUS[l.status] || l.status));
      leads.append(h('div', { class: 'mkrow' }, h('span', {}, h('b', {}, who), ' wants to contact you', l.message ? h('div', { class: 'small' }, '“' + l.message + '”') : null), right));
    });
    root.append(leads); return root;
  }

  // Jobs that match the skills on this resume (filled in after the page is shown). New ones are marked; opening the list marks them as seen.
  function matchesCard(c, key) {
    const card = h('div', { class: 'mkcard' }, h('h3', {}, 'Jobs that match your skills')), list = h('div'), toggle = h('button', { class: 'btn', type: 'button' });
    const paint = on => { c.alerts = on; toggle.textContent = on ? 'Turn job alerts off' : 'Turn job alerts on'; };   // c is the resume the Edit form is filled from, so keep it in step
    paint(c.alerts);
    toggle.onclick = async () => { toggle.disabled = true; const r = await call('resume-alerts', { key, on: !(toggle.dataset.on === '1' || (toggle.dataset.on === undefined && c.alerts)) }); toggle.disabled = false;
      if (r.ok) { toggle.dataset.on = r.alerts ? '1' : '0'; paint(r.alerts); load(); } };
    async function load() {
      list.replaceChildren(h('p', { class: 'small' }, 'Loading…')); const r = await call('job-matches', { key });
      if (!r.ok) return list.replaceChildren(msg(r.err, true)); paint(r.alerts); toggle.dataset.on = r.alerts ? '1' : '0';
      if (!r.alerts) return list.replaceChildren(h('p', { class: 'small' }, 'Job alerts are off. Turn them on to be told when a job matches your skills.'));
      if (!r.approved) return list.replaceChildren(h('p', { class: 'small' }, 'Alerts start as soon as your resume is approved. We will also show the jobs that are already open.'));
      list.replaceChildren(...(r.matches.length ? r.matches.map(m => h('button', { type: 'button', class: 'mkc', style: 'margin-bottom:8px;width:100%', onclick: () => jobDetail({ ...m, mine: false }) },
        h('div', { class: 'mkc-b' }, h('b', {}, m.title, m.isNew ? h('span', { class: 'badge', style: 'margin-left:8px' }, 'NEW') : null), h('span', {}, `${m.company} · ${m.city} · ${m.jobtype}`), h('small', {}, 'Matches your skills: ' + m.why))))
        : [h('p', { class: 'small' }, 'No matching jobs yet. We will tell you here and in the chat as soon as one is posted.')]));
    }
    card.append(h('p', { class: 'small' }, 'When a new job mentions your skills, in your city (or work from home), you get an alert here and in the chat. Turn on browser notifications in the Alerts button to also hear about it when this tab is in the background.'), toggle, list);
    load(); return card;
  }

  // =========================================================== HIRE TALENT (recruiters)
  async function hireView() {
    const key = localStorage.getItem(HKEY);
    if (!key) return recruiterReg();
    const r = await call('recruiter-login', { key });
    if (!r.ok) { localStorage.removeItem(HKEY); return recruiterReg(r.err); }
    if (r.status !== 'approved') return recruiterWait(r.status, key);
    return recruiterHome(r, key);
  }
  function keyBox(key) { return h('div', { class: 'mkmsg' }, 'Your recruiter key (save it to log in on another device): ', h('br'), h('b', { style: 'word-break:break-all;user-select:all' }, key)); }
  function recruiterWait(status, key) {
    const t = { pending: 'Your registration is with the LocalChat team. We may call the mobile number you gave to verify your company. You can see resumes once you are approved.',
      rejected: 'Your registration was not approved.', suspended: 'Your recruiter account is suspended.' }[status] || 'Your account is not active.';
    return h('div', { class: 'mkcard' }, h('h3', {}, 'Recruiter registration'), msg(t, status !== 'pending'), keyBox(key), h('p', {}, h('button', { class: 'btn', type: 'button', onclick: () => M.refresh() }, 'Check again')));
  }
  function recruiterReg(err) {
    const f = {}, out = h('div', {}, err ? msg(err, true) : null), agree = h('input', { type: 'checkbox', id: 'rc-agree' });
    const fld = (id, lab, ph, extra) => [label(lab, 'rc-' + id), (f[id] = txt(ph, { id: 'rc-' + id, ...extra }))];
    const go = h('button', { class: 'btn pri', type: 'button' }, 'Register');
    go.onclick = async () => {
      go.disabled = true; const r = await call('recruiter-register', { name: f.name.value, company: f.company.value, phone: f.phone.value, city: f.city.value, consent: agree.checked }); go.disabled = false;
      if (!r.ok) return out.replaceChildren(msg(r.err, true)); localStorage.setItem(HKEY, r.key); M.refresh();
    };
    const kf = txt('Paste your recruiter key', { id: 'rc-key', maxlength: 40 });
    return h('div', {}, h('div', { class: 'mkcard' }, h('h3', {}, 'Register as a recruiter'),
      h('p', { class: 'small' }, 'Only recruiters verified by the LocalChat team can see resumes. Candidates choose whether to talk to you, and the team connects you.'),
      ...fld('name', 'Your name', 'Full name'), ...fld('company', 'Company', 'Company name'), ...fld('phone', 'Mobile number (private: only the LocalChat team sees it)', '10-digit mobile', { inputmode: 'numeric', maxlength: 14 }), ...fld('city', 'City', 'e.g. Hyderabad'),
      h('label', { class: 'check', for: 'rc-agree', style: 'font-weight:400' }, agree, 'I will use candidate details only to recruit for genuine jobs, will never ask candidates for money, and agree that LocalChat may suspend my account.'),
      h('p', {}, go), out),
      h('div', { class: 'mkcard' }, h('h3', {}, 'Already registered?'), kf, h('p', {}, h('button', { class: 'btn', type: 'button', onclick: async () => {
        const r = await call('recruiter-login', { key: kf.value.trim() }); if (!r.ok) return out.replaceChildren(msg(r.err, true)); localStorage.setItem(HKEY, kf.value.trim()); M.refresh();
      } }, 'Log in'))));
  }
  let sub = 'talent';
  function recruiterHome(r, key) {
    const root = h('div'), bar = h('div', { class: 'mkchips', style: 'margin-bottom:12px' }), area = h('div');
    const subs = [['talent', 'Find talent'], ['post', 'Post a job'], ['mine', 'My jobs'], ['leads', 'Requests & applicants']];
    const go = async k => {
      sub = k; bar.replaceChildren(...subs.map(([id, l]) => h('button', { type: 'button', class: 'btn' + (id === k ? ' pri' : ''), onclick: () => go(id) }, l)));
      area.replaceChildren(h('p', { class: 'small' }, 'Loading…')); const el = await SUBS[k](key); if (sub === k) area.replaceChildren(el);
    };
    root.append(h('p', { class: 'small' }, `Signed in as ${r.name}, ${r.company}.`), bar, area); go(sub); return root;
  }
  const tf = {};
  const SUBS = {
    talent(key) {
      const grid = h('div', { class: 'mkgrid' }), root = h('div');
      async function load() {
        grid.replaceChildren(h('p', { class: 'small' }, 'Loading…')); const r = await call('resumes', { filters: tf });
        if (!r.ok) return grid.replaceChildren(msg(r.err, true));
        grid.replaceChildren(...(r.resumes.length ? r.resumes.map(c => h('button', { type: 'button', class: 'mkc', onclick: () => resumeDetail(c, key) },
          h('div', { class: 'mkc-b' }, h('b', {}, `${c.name} · ${c.headline}`), h('span', {}, `${c.exp} yr · ${c.city}`), h('small', {}, c.skills.slice(0, 6).join(', ')), c.expected ? h('small', {}, 'Expects ' + c.expected) : null)))
          : [h('p', { class: 'small' }, 'No approved resumes match yet. Try fewer filters.')]));
      }
      const form = h('form', { class: 'mkf', onsubmit: e => { e.preventDefault(); load(); } });
      [['q', 'Skill or role', 'text'], ['city', 'City', 'text'], ['minExp', 'Min years', 'number'], ['maxExp', 'Max years', 'number']].forEach(([k, ph, type]) => {
        const el = h('input', { type, placeholder: ph, 'aria-label': ph, value: tf[k] || '', min: 0 }); el.oninput = () => { tf[k] = el.value; }; form.append(el);
      });
      const jt = sel(JOBTYPES, 'Job type'); jt.value = tf.jobtype || ''; jt.onchange = () => { tf.jobtype = jt.value; load(); }; form.append(jt, h('button', { class: 'btn pri' }, 'Search'));
      root.append(h('p', { class: 'small' }, 'Phone numbers are never shown. Use "Ask to contact": the candidate decides, then the LocalChat team connects you.'), form, grid); load(); return root;
    },
    post() {
      const F = {}, out = h('div'); const fld = (id, lab, el) => { F[id] = el; el.id = 'jb-' + id; return [label(lab, 'jb-' + id), el]; };
      const go = h('button', { class: 'btn pri', type: 'button' }, 'Submit for approval');
      go.onclick = async () => {
        go.disabled = true;
        const r = await call('job-create', { title: F.title.value, category: F.category.value, jobtype: F.jobtype.value, city: F.city.value, exp: F.exp.value, salary: F.salary.value, descr: F.descr.value }); go.disabled = false;
        out.replaceChildren(msg(r.ok ? (r.status === 'active' ? 'Your job is live.' : 'Submitted! It goes live once the LocalChat team approves it.') : r.err, !r.ok));
        if (r.ok) ['title', 'descr'].forEach(k => { F[k].value = ''; });
      };
      return h('div', { class: 'mkcard' }, h('h3', {}, 'Post a job'), scamNote(), ...fld('title', 'Job title', txt('e.g. Accounts Executive')), ...fld('category', 'Category', sel(CATS, 'Choose…')), ...fld('jobtype', 'Job type', sel(JOBTYPES, 'Choose…')),
        ...fld('city', 'City', txt('e.g. Hyderabad')), ...fld('exp', 'Experience wanted', txt('e.g. 2-4 years or Fresher')), ...fld('salary', 'Salary (optional)', txt('e.g. ₹20,000-30,000 per month')),
        ...fld('descr', 'Description', h('textarea', { maxlength: 800, placeholder: 'What the job involves, skills needed, working hours. Do not add phone numbers or links: candidates apply through LocalChat.' })), h('p', {}, go), out);
    },
    async mine() {
      const r = await call('job-mine'), card = h('div', { class: 'mkcard' }, h('h3', {}, 'Your jobs')); if (!r.ok) return msg(r.err, true);
      if (!r.jobs.length) card.append(h('p', { class: 'small' }, 'No jobs yet.'));
      r.jobs.forEach(j => card.append(h('div', { class: 'mkrow' }, h('span', {}, h('b', {}, j.title), ` · ${j.city} `, h('span', { class: 'badge' }, STATUS[j.status] || j.status), j.status === 'active' ? h('span', { class: 'badge' }, `${j.matches} candidate${j.matches === 1 ? '' : 's'} matched`) : null),
        h('span', {}, ...(j.status === 'active' ? [h('button', { class: 'btn', type: 'button', onclick: async () => { await call('job-update', { id: j.id, status: 'filled' }); M.refresh(); } }, 'Mark filled')] : []),
          ...(j.status !== 'removed' && j.status !== 'filled' ? [h('button', { class: 'btn warn', type: 'button', onclick: async () => { if (confirm('Remove this job?')) { await call('job-update', { id: j.id, status: 'removed' }); M.refresh(); } } }, 'Remove')] : [])))));
      return card;
    },
    async leads(key) {
      const r = await call('recruiter-leads'), card = h('div', { class: 'mkcard' }, h('h3', {}, 'Requests and applicants')); if (!r.ok) return msg(r.err, true);
      if (!r.leads.length) card.append(h('p', { class: 'small' }, 'Nothing yet. Contact requests you send, and candidates who apply to your jobs, appear here.'));
      r.leads.forEach(l => {
        const state = l.kind === 'apply' ? { new: 'Applied: the team will connect you if you ask', connected: 'Connected by LocalChat', closed: 'Closed' }[l.status] : { new: 'Waiting for the candidate to answer', accepted: 'Accepted: LocalChat will connect you', declined: 'Declined', connected: 'Connected by LocalChat', closed: 'Closed' }[l.status];
        card.append(h('div', { class: 'mkrow' }, h('span', {}, h('b', {}, `${l.name || 'Candidate'} · ${l.headline || ''}`), h('div', { class: 'small' }, l.kind === 'apply' ? `Applied for ${l.job || 'your job'}` : 'You asked to contact them')),
          h('span', {}, h('span', { class: 'badge' }, state || l.status), l.hasFile ? h('button', { class: 'btn', type: 'button', onclick: e => download(l.resumeId, key, e.target) }, 'Resume PDF') : null)));
      });
      return card;
    }
  };
  async function download(id, key, btn, out) {
    btn.disabled = true;
    try {
      const res = await fetch(`/jobs/resume/${id}/file`, { headers: { 'x-recruiter-key': key } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Download failed.');
      const a = document.createElement('a'); a.href = URL.createObjectURL(await res.blob()); a.download = `resume-${id}.pdf`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { if (out) out.replaceChildren(msg(e.message, true)); else alert(e.message); } finally { btn.disabled = false; }
  }
  function resumeDetail(c, key) {
    const dlg = M.dialog(), out = h('div'), note = h('textarea', { maxlength: 200, placeholder: 'A short message for the candidate (optional). Do not add phone numbers.', id: 'ct-note' });
    const ask = h('button', { class: 'btn pri', type: 'button' }, 'Ask to contact');
    ask.onclick = async () => { ask.disabled = true; const r = await call('resume-contact', { resumeId: c.id, message: note.value }); ask.disabled = false;
      out.replaceChildren(msg(r.ok ? 'Request sent. If the candidate accepts, the LocalChat team will connect you. Track it under "Requests & applicants".' : r.err, !r.ok)); if (r.ok) ask.remove(); };
    const dl = h('button', { class: 'btn', type: 'button' }, 'Download resume (PDF)'); dl.onclick = () => download(c.id, key, dl, out);
    const rep = h('button', { class: 'btn warn', type: 'button', onclick: async () => { const reason = prompt('What is wrong with this resume?'); if (reason === null) return; const r = await call('job-report', { id: c.id, kind: 'resume', reason }); out.replaceChildren(msg(r.ok ? 'Thanks, we will review it.' : r.err, !r.ok)); } }, 'Report');
    dlg.replaceChildren(h('div', {}, h('div', { class: 'mkrow' }, h('h2', { style: 'margin:0' }, `${c.name} · ${c.headline}`), h('button', { class: 'btn', type: 'button', onclick: () => { dlg.style.display = 'none'; } }, 'Close')),
      chips([c.city, `${c.exp} yr experience`, c.jobtype, c.expected && 'Expects ' + c.expected]), h('p', {}, h('b', {}, 'Skills: '), c.skills.join(', ')),
      c.education ? h('p', {}, h('b', {}, 'Education: '), c.education) : null, c.summary ? h('p', {}, c.summary) : null, h('p', { class: 'small' }, `Updated ${when(c.updated)}. Approved by the LocalChat team. Contact details are private.`),
      label('Message to the candidate', 'ct-note'), note, out, h('div', { class: 'mkchips' }, ask, c.hasFile ? dl : null, rep)));
    dlg.style.display = 'block';
  }

  // =========================================================== live updates
  const here = t => M.isOpen() && M.kind() === 'jobs' && (!t || t.includes(M.tab()));
  socket.on('resume-update', u => { addSys(`Your resume: ${STATUS[u.status] || u.status}${u.note ? ' — ' + u.note : ''}`); if (here(['resume'])) M.refresh(); });
  socket.on('lead-update', l => {
    let t;
    if (l.forRecruiter) t = l.kind === 'apply' ? `${l.name || 'A candidate'} applied for your job.` : ({ accepted: `${l.name || 'The candidate'} accepted your request. LocalChat will connect you.`, declined: `${l.name || 'The candidate'} declined your request.`, connected: 'LocalChat has connected you with a candidate.' }[l.status]);
    else t = l.kind === 'contact' ? ({ new: 'A recruiter wants to contact you. Open Jobs > My resume to accept or decline.', connected: 'LocalChat has connected you with a recruiter.' }[l.status]) : (l.status === 'connected' ? 'LocalChat has connected you with the recruiter you applied to.' : null);
    if (t) addSys(t); if (here(['resume', 'hire'])) M.refresh();
  });
  let announced = -1;
  socket.on('job-match', m => {   // a job that suits this candidate was just posted (or their resume was approved and jobs already match)
    const t = m.count > 1 ? `${m.count} jobs match your skills, for example "${m.title}" at ${m.company}. Open Jobs > My resume.` : `New job for you: ${m.title} at ${m.company}${m.city ? ' (' + m.city + ')' : ''}. Open Jobs > My resume.`;
    addSys(t); alertMe('job', m.count > 1 ? `${m.count} jobs match your skills` : m.title); if (here(['resume'])) M.refresh();
  });
  socket.on('joined', async () => {   // after a reconnect, tell the server who we are again so notifications keep arriving
    const rk = localStorage.getItem(RKEY), hk = localStorage.getItem(HKEY);
    if (rk) { const r = await call('resume-mine', { key: rk }); const n = r.ok && r.resume.alerts ? r.resume.newMatches : 0; if (n > 0 && n !== announced) { announced = n; addSys(`You have ${n} new job match${n === 1 ? '' : 'es'}. Open Jobs > My resume.`); } }
    if (hk) call('recruiter-login', { key: hk });
  });

  M.register('jobs', { title: 'Jobs & Careers', tabs: [['jobs', 'Find jobs'], ['resume', 'My resume'], ['hire', 'Hire talent']], views: { jobs: jobsBrowse, resume: resumeView, hire: hireView } });
})();
