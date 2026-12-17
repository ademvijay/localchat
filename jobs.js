// Jobs & Careers: job seekers post a resume, recruiters (approved by the admin) browse approved resumes and post jobs.
//
// Privacy rules built into this module:
//  - A resume is visible to recruiters only after the admin approves it. Any later edit sends it back for approval.
//  - Recruiters are verified by the admin first (the admin sees their phone number and company).
//  - A phone number never leaves the database except to the admin. Recruiters see a short display name ("Ravi K.") and the profile.
//  - A recruiter cannot contact a candidate directly: they send a request, the candidate accepts or declines, and the admin connects both.
//  - Candidates can delete their resume at any time; resumes and job openings expire on their own.
const crypto = require('crypto');
const express = require('express');
const { q, qx, log, isMem } = require('./db');
const sec = require('./security');

const RESUME_DAYS = parseInt(process.env.RESUME_DAYS) || 60;
const JOB_DAYS = parseInt(process.env.JOB_DAYS) || 30;
const AUTO_APPROVE_JOBS = process.env.AUTO_APPROVE_JOBS === '1';
const MAX_FILE = 1e6;   // 1 MB resume PDF
const RESUMES_PER_IP = parseInt(process.env.RESUMES_PER_IP_DAY) || 3;   // new resumes one network can create per day (shared mobile networks: raise it if real users are refused)

const JOBTYPES = ['Full-time', 'Part-time', 'Internship', 'Contract', 'Work from home'];
const CATEGORIES = ['IT & Software', 'Sales & Marketing', 'Customer Support', 'Accounts & Finance', 'Teaching', 'Healthcare', 'Engineering & Manufacturing',
  'Delivery & Logistics', 'Hospitality & Retail', 'Admin & Office', 'Other'];
// Genuine employers never charge candidates. Posts that ask for money are refused (a very common job-scam pattern).
const SCAM = /(registration|joining|security|training|processing|application|kit|uniform|id\s*card)\s*(fee|fees|deposit|charges?|amount)|\bpay\s+(first|to apply|to join|rs\.?|₹)|\bdeposit\b|\brefundable\b|\bsend\s+money\b|\bwestern\s*union\b|\bgift\s*card\b/i;

const enc = b => isMem ? b.toString('base64') : b;                 // the in-memory test database cannot store raw bytes
const dec = d => isMem ? Buffer.from(Buffer.from(d).toString(), 'base64') : Buffer.from(d);
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => new Date().toISOString();
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const int = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : NaN; };
const ins = (arr, off = 1) => arr.map((_, i) => '$' + (i + off)).join(',');
const phoneOf = v => { const d = String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); return /^[6-9]\d{9}$/.test(d) ? d : ''; };
const keyOk = k => /^[0-9a-f]{32}$/.test(String(k || ''));
const newKey = () => crypto.randomBytes(16).toString('hex');
const displayName = n => { const w = n.split(' ').filter(Boolean); return w.length < 2 ? (w[0] || 'Candidate') : `${w[0]} ${w[w.length - 1][0].toUpperCase()}.`; };
const addDays = d => new Date(Date.now() + d * 864e5).toISOString();
const DANGEROUS_PDF = /\/(JavaScript|JS|Launch|EmbeddedFile|OpenAction|RichMedia|XFA|SubmitForm|ImportData)\b/;

// ---- job-match alerts ----
// A job matches a candidate when their skills appear in the job (a skill in the TITLE counts double, one in the description counts once),
// or the job title contains the role they are looking for. Very common skills ("communication") count only half. Location and job type must fit.
const GENERIC = new Set(['communication', 'teamwork', 'team work', 'ms office', 'microsoft office', 'leadership', 'hard working', 'hardworking', 'english', 'hindi', 'telugu', 'time management', 'problem solving', 'computer', 'basic computer', 'typing']);
const STOPWORDS = new Set(['with', 'from', 'and', 'the', 'for', 'senior', 'junior', 'assistant']);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasTerm = (text, term) => new RegExp(`(?<![a-z0-9+#.])${esc(term)}(?![a-z0-9+#])`, 'i').test(text);   // whole word; works for "c++", "node.js", ".net"
const MATCH_MIN = 2, NOTICES_PER_DAY = 10;
function scoreMatch(resume, job) {
  const title = `${job.title} ${job.category}`.toLowerCase(), body = String(job.descr || '').toLowerCase(), hits = []; let score = 0;
  for (const k of String(resume.skills || '').split(',').map(x => x.trim().toLowerCase()).filter(x => x.length >= 2)) {
    const weight = GENERIC.has(k) ? 0.5 : null;
    if (hasTerm(title, k)) { score += weight ?? 2; hits.push(k); } else if (hasTerm(body, k)) { score += weight ?? 1; hits.push(k); }
  }
  for (const w of String(resume.headline || '').toLowerCase().split(/[^a-z0-9+#.]+/).filter(x => x.length >= 4 && !STOPWORDS.has(x))) if (!hits.includes(w) && hasTerm(title, w)) { score += 2; hits.push(w); }
  return { score, hits: [...new Set(hits)].slice(0, 6) };
}
const cityFits = (a, b) => { a = String(a || '').toLowerCase().trim(); b = String(b || '').toLowerCase().trim(); return !!a && !!b && (a.includes(b) || b.includes(a)); };
const fits = (resume, job) => {
  if (resume.jobtype && resume.jobtype !== job.jobtype && job.jobtype !== 'Work from home') return false;   // asked for full-time, job is an internship
  return job.jobtype === 'Work from home' || cityFits(resume.city, job.city);
};

module.exports = ({ app, io, users, clean }) => {
  const rate = sec.rate;
  const resumeByKey = async key => keyOk(key) ? (await q('SELECT * FROM resumes WHERE key_hash = $1', [sha(key)]))[0] : null;
  const recruiterByKey = async key => keyOk(key) ? (await q('SELECT id, name, company, status FROM recruiters WHERE key_hash = $1', [sha(key)]))[0] : null;
  const publicResume = r => ({ id: r.id, name: r.display_name, city: r.city, headline: r.headline, skills: String(r.skills || '').split(',').map(x => x.trim()).filter(Boolean),
    exp: r.exp, education: r.education, summary: r.summary, expected: r.expected, jobtype: r.jobtype, hasFile: !!(r.share_file && r.file_size), updated: r.updated });

  // ------------------------------------------------------------ HTTP: resume upload (candidate) and download (approved recruiter)
  const uploadGate = async (req, res, next) => {   // runs BEFORE the file is read
    try {
      if (!rate('rup:' + sec.ipOfReq(req), 10, 36e5)) return res.status(429).json({ error: 'Too many uploads. Try again later.' });
      if ((parseInt(req.headers['content-length']) || 0) > MAX_FILE + 2e5) return res.status(413).json({ error: 'The PDF must be smaller than 1 MB.' });
      const r = await resumeByKey(req.headers['x-resume-key']);
      if (!r) return res.status(403).json({ error: 'Resume not found. Save your details first.' });
      req.resumeRow = r; next();
    } catch { res.status(500).json({ error: 'Upload failed.' }); }
  };
  app.post('/jobs/resume-upload', sec.sameOriginOnly, uploadGate, express.raw({ type: () => true, limit: '1.1mb' }), async (req, res) => {
    try {
      const b = req.body;
      if (!Buffer.isBuffer(b) || b.length < 100 || b.subarray(0, 5).toString() !== '%PDF-') return res.status(400).json({ error: 'Please upload a PDF file.' });
      if (b.length > MAX_FILE) return res.status(413).json({ error: 'The PDF must be smaller than 1 MB.' });
      if (DANGEROUS_PDF.test(b.toString('latin1'))) return res.status(400).json({ error: 'This PDF contains scripts or attached files, which are not allowed. Save or print your resume as a plain PDF and try again.' });
      await qx("UPDATE resumes SET file = $1, file_size = $2, file_hash = $3, status = 'pending', note = '', updated = $4 WHERE id = $5", [enc(b), b.length, sha(b.toString('latin1')).slice(0, 16), now(), req.resumeRow.id]);
      log('resume_file', 'resume #' + req.resumeRow.id, `${b.length} bytes`);
      res.json({ ok: true, size: b.length });
    } catch (e) { console.error('resume upload', e.message); res.status(500).json({ error: 'Upload failed.' }); }
  });
  app.use('/jobs', (err, req, res, next) => res.status(err.status || 400).json({ error: err.type === 'entity.too.large' ? 'The PDF must be smaller than 1 MB.' : 'Bad upload.' }));

  app.get('/jobs/resume/:id/file', sec.sameOriginOnly, async (req, res) => {
    try {
      const rc = await recruiterByKey(req.headers['x-recruiter-key']);
      if (!rc || rc.status !== 'approved') return res.status(403).json({ error: 'Your recruiter account is not approved.' });
      if (!rate('rdl:' + rc.id, 40, 36e5)) return res.status(429).json({ error: 'Download limit reached. Try again later.' });
      const r = (await q("SELECT id, file, share_file FROM resumes WHERE id = $1 AND status = 'approved' AND expires > $2", [parseInt(req.params.id), now()]))[0];
      if (!r || !r.share_file || !r.file) return res.status(404).json({ error: 'No resume file.' });
      log('resume_download', rc.name + ' (' + rc.company + ')', '#' + r.id);
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="resume-${r.id}.pdf"`, 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }).end(dec(r.file));
    } catch { res.status(500).json({ error: 'Download failed.' }); }
  });

  // ------------------------------------------------------------ notifications (also used by admin.js)
  const notifyResume = async id => {
    const r = (await q('SELECT id, status, note FROM resumes WHERE id = $1', [id]))[0]; if (!r) return;
    for (const [sid, u] of users) if (u.resumeId === id) io.to(sid).emit('resume-update', { status: r.status, note: r.note });
  };
  const notifyLead = async id => {
    const l = (await q('SELECT l.id, l.kind, l.status, l.resume_id, l.recruiter_id, r.display_name, r.headline FROM job_leads l LEFT JOIN resumes r ON r.id = l.resume_id WHERE l.id = $1', [id]))[0]; if (!l) return;
    for (const [sid, u] of users) {
      if ((u.recruiter && u.recruiter.id === l.recruiter_id) || u.resumeId === l.resume_id) io.to(sid).emit('lead-update', { id: l.id, kind: l.kind, status: l.status, name: l.display_name, headline: l.headline, forRecruiter: !!(u.recruiter && u.recruiter.id === l.recruiter_id) });
    }
  };
  const noticesToday = new Map();   // resume id -> [times]; keeps a busy day from flooding one person with live pop-ups (the list always has everything)
  const canNotify = id => { const t = Date.now(), a = (noticesToday.get(id) || []).filter(x => t - x < 864e5); if (a.length >= NOTICES_PER_DAY) { noticesToday.set(id, a); return false; } a.push(t); noticesToday.set(id, a); return true; };
  const notifyMatch = (resumeId, payload) => { if (!canNotify(resumeId)) return; for (const [sid, u] of users) if (u.resumeId === resumeId) io.to(sid).emit('job-match', payload); };
  // A job went live: find every candidate it suits and tell them.
  const matchJob = async jobId => {
    try {
      const job = (await q("SELECT id, title, company, descr, city, category, jobtype FROM jobs WHERE id = $1 AND status = 'active' AND expires > $2", [jobId, now()]))[0]; if (!job) return 0;
      const cands = await q("SELECT id, skills, headline, city, jobtype FROM resumes WHERE status = 'approved' AND expires > $1 AND (alerts IS NULL OR alerts <> 0) LIMIT 5000", [now()]);
      const done = new Set((await q('SELECT resume_id FROM job_matches WHERE job_id = $1', [jobId])).map(x => x.resume_id)); let n = 0;
      for (const c of cands) {
        if (done.has(c.id) || !fits(c, job)) continue; const m = scoreMatch(c, job); if (m.score < MATCH_MIN) continue;
        await qx('INSERT INTO job_matches (at, resume_id, job_id, score, reason, seen) VALUES ($1,$2,$3,$4,$5,0)', [now(), c.id, jobId, Math.round(m.score), m.hits.join(', ')]); n++;
        notifyMatch(c.id, { count: 1, jobId, title: job.title, company: job.company, city: job.city, hits: m.hits });
      }
      if (n) log('job_match', 'job #' + jobId, `${n} candidate(s)`); return n;
    } catch (e) { console.error('matchJob', e.message); return 0; }
  };
  // A resume was approved (or alerts were switched on): find the live jobs that already suit it.
  const matchResume = async resumeId => {
    try {
      const r = (await q("SELECT id, skills, headline, city, jobtype FROM resumes WHERE id = $1 AND status = 'approved' AND expires > $2 AND (alerts IS NULL OR alerts <> 0)", [resumeId, now()]))[0]; if (!r) return 0;
      const jobsL = await q("SELECT id, title, company, descr, city, category, jobtype FROM jobs WHERE status = 'active' AND expires > $1 ORDER BY id DESC LIMIT 500", [now()]);
      const done = new Set((await q('SELECT job_id FROM job_matches WHERE resume_id = $1', [resumeId])).map(x => x.job_id)); const found = [];
      for (const j of jobsL) { if (done.has(j.id) || !fits(r, j)) continue; const m = scoreMatch(r, j); if (m.score >= MATCH_MIN) { await qx('INSERT INTO job_matches (at, resume_id, job_id, score, reason, seen) VALUES ($1,$2,$3,$4,$5,0)', [now(), resumeId, j.id, Math.round(m.score), m.hits.join(', ')]); found.push(j); } }
      if (found.length) notifyMatch(resumeId, { count: found.length, title: found[0].title, company: found[0].company });
      return found.length;
    } catch (e) { console.error('matchResume', e.message); return 0; }
  };
  const fileOf = async id => { const r = (await q('SELECT file FROM resumes WHERE id = $1', [id]))[0]; return r && r.file ? dec(r.file) : null; };

  // ------------------------------------------------------------ socket events
  const attach = socket => {
    const on = (ev, fn) => socket.on(ev, async (p, ack) => {
      if (typeof p === 'function') { ack = p; p = {}; }
      ack = typeof ack === 'function' ? ack : () => {};
      const u = users.get(socket.id);
      if (!u) return ack({ ok: false, err: 'Join the chat first.' });
      try { await fn(u, p && typeof p === 'object' ? p : {}, ack); }
      catch (e) { console.error(ev, e.message); ack({ ok: false, err: 'Something went wrong. Please try again.' }); }
    });
    const err = (ack, msg) => ack({ ok: false, err: msg });
    const approvedRecruiter = async u => {
      if (!u.recruiter) return false;
      const r = (await q('SELECT status FROM recruiters WHERE id = $1', [u.recruiter.id]))[0];
      if (!r || r.status !== 'approved') { u.recruiter = null; return false; }
      return true;
    };

    // ---- job seeker: resume ----
    on('resume-save', async (u, p, ack) => {
      const name = str(p.name, 40).replace(/[^\p{L} .'\-]/gu, '').trim(), phone = phoneOf(p.phone), city = clean(str(p.city, 40), 40);
      const headline = clean(str(p.headline, 80), 80), education = clean(str(p.education, 120), 120), summary = clean(str(p.summary, 600), 600), expected = clean(str(p.expected, 40), 40);
      const exp = int(p.exp), jobtype = JOBTYPES.includes(p.jobtype) ? p.jobtype : '';
      const skills = [...new Set(String(p.skills || '').split(/[,\n]/).map(x => clean(str(x, 25), 25)).filter(x => x.length >= 2))].slice(0, 15);
      if (p.consent !== true) return err(ack, 'Please tick the box to agree before saving your resume.');
      if (name.length < 2) return err(ack, 'Enter your name.');
      if (!phone) return err(ack, 'Enter a valid 10-digit mobile number. Only the LocalChat team sees it.');
      if (city.length < 2) return err(ack, 'Enter your city.');
      if (headline.length < 3) return err(ack, 'Write the job you are looking for, for example "Accountant" or "Java Developer".');
      if (!skills.length) return err(ack, 'Add at least one skill, separated by commas.');
      if (!(exp >= 0 && exp <= 50)) return err(ack, 'Enter your years of experience (0 if you are a fresher).');
      const existing = p.key ? await resumeByKey(p.key) : null;
      if (p.key && !existing) return err(ack, 'Resume key not recognised.');
      if (!rate((existing ? 'rsu:' : 'rsc:') + u.ip, existing ? 20 : RESUMES_PER_IP, 864e5)) return err(ack, existing ? 'Too many changes today.' : 'Too many resumes created from your network today.');
      const alertsOn = p.alerts === false ? 0 : 1;
      const vals = [now(), name, displayName(name), phone, city, headline, skills.join(', '), exp, education, summary, expected, jobtype, p.shareFile === false ? 0 : 1];
      if (existing) {   // any edit goes back to the admin for approval, so an approved resume cannot be swapped for something else
        await qx(`UPDATE resumes SET updated=$1, name=$2, display_name=$3, phone=$4, city=$5, headline=$6, skills=$7, exp=$8, education=$9, summary=$10, expected=$11, jobtype=$12, share_file=$13, alerts=$14, status='pending', note='' WHERE id=$15`, [...vals, alertsOn, existing.id]);
        u.resumeId = existing.id; log('resume_edit', u.nick, `#${existing.id} ${headline}`);
        return ack({ ok: true, id: existing.id, status: 'pending' });
      }
      const key = newKey();
      const r = await qx(`INSERT INTO resumes (at, updated, expires, key_hash, ip, name, display_name, phone, city, headline, skills, exp, education, summary, expected, jobtype, share_file, file, file_size, file_hash, status, note, alerts)
        VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING id`,
        [now(), addDays(RESUME_DAYS), sha(key), u.ip, name, displayName(name), phone, city, headline, skills.join(', '), exp, education, summary, expected, jobtype, vals[12], null, 0, '', 'pending', '', alertsOn]);
      u.resumeId = r[0].id; log('resume', u.nick, `#${r[0].id} ${headline}`);
      ack({ ok: true, id: r[0].id, key, status: 'pending' });
    });

    on('resume-mine', async (u, p, ack) => {
      if (!rate('rsm:' + socket.id, 30, 60e3)) return err(ack, 'Too many requests. Please wait a moment.');
      const r = await resumeByKey(p.key); if (!r) return err(ack, 'Resume key not recognised.');
      u.resumeId = r.id;
      const leads = await q(`SELECT l.id, l.at, l.kind, l.status, l.message, rc.company, rc.name AS recruiter, j.title AS job FROM job_leads l LEFT JOIN recruiters rc ON rc.id = l.recruiter_id LEFT JOIN jobs j ON j.id = l.job_id WHERE l.resume_id = $1 ORDER BY l.id DESC LIMIT 50`, [r.id]);
      const nm = (await q("SELECT COUNT(*) AS n FROM job_matches m JOIN jobs j ON j.id = m.job_id WHERE m.resume_id = $1 AND m.seen = 0 AND j.status = 'active' AND j.expires > $2", [r.id, now()]))[0];
      ack({ ok: true, resume: { id: r.id, name: r.name, phone: r.phone, city: r.city, headline: r.headline, skills: r.skills, exp: r.exp, education: r.education, summary: r.summary, expected: r.expected,
        jobtype: r.jobtype, shareFile: !!r.share_file, fileSize: r.file_size || 0, status: r.status, note: r.note, expires: r.expires, updated: r.updated, alerts: r.alerts !== 0, newMatches: Number(nm && nm.n) || 0 }, leads });
    });

    on('resume-alerts', async (u, p, ack) => {   // switch job-match alerts on or off
      const r = await resumeByKey(p.key); if (!r) return err(ack, 'Resume key not recognised.');
      const on_ = p.on === true; await qx('UPDATE resumes SET alerts = $1 WHERE id = $2', [on_ ? 1 : 0, r.id]); u.resumeId = r.id;
      const found = on_ ? await matchResume(r.id) : 0; ack({ ok: true, alerts: on_, found });
    });

    on('job-matches', async (u, p, ack) => {   // the list of live jobs that match this candidate's skills (newest first); opening it marks them as seen
      if (!rate('jmt:' + socket.id, 30, 60e3)) return err(ack, 'Too many requests. Please wait a moment.');
      const r = await resumeByKey(p.key); if (!r) return err(ack, 'Resume key not recognised.'); u.resumeId = r.id;
      const rows = await q(`SELECT m.id, m.seen, m.reason, j.id AS job_id, j.at, j.title, j.company, j.descr, j.city, j.category, j.jobtype, j.exp, j.salary FROM job_matches m JOIN jobs j ON j.id = m.job_id
        WHERE m.resume_id = $1 AND j.status = 'active' AND j.expires > $2 ORDER BY m.id DESC LIMIT 30`, [r.id, now()]);
      if (rows.some(x => x.seen === 0)) await q('UPDATE job_matches SET seen = 1 WHERE resume_id = $1', [r.id]);
      ack({ ok: true, alerts: r.alerts !== 0, approved: r.status === 'approved', matches: rows.map(x => ({ id: x.job_id, at: x.at, title: x.title, company: x.company, descr: x.descr, city: x.city, category: x.category, jobtype: x.jobtype, exp: x.exp, salary: x.salary, why: x.reason, isNew: x.seen === 0 })) });
    });

    on('resume-delete', async (u, p, ack) => {
      const r = await resumeByKey(p.key); if (!r) return err(ack, 'Resume key not recognised.');
      await qx('DELETE FROM job_leads WHERE resume_id = $1', [r.id]); await qx('DELETE FROM job_matches WHERE resume_id = $1', [r.id]); await qx('DELETE FROM resumes WHERE id = $1', [r.id]);
      u.resumeId = null; log('resume_delete', u.nick, '#' + r.id); ack({ ok: true });
    });

    on('resume-renew', async (u, p, ack) => {
      const r = await resumeByKey(p.key); if (!r) return err(ack, 'Resume key not recognised.');
      await qx('UPDATE resumes SET expires = $1 WHERE id = $2', [addDays(RESUME_DAYS), r.id]); ack({ ok: true });
    });

    on('resume-respond', async (u, p, ack) => {   // the candidate's consent: only after "Accept" does the admin connect the recruiter
      const r = await resumeByKey(p.key); if (!r) return err(ack, 'Resume key not recognised.');
      const id = parseInt(p.leadId), l = (await q("SELECT id, status FROM job_leads WHERE id = $1 AND resume_id = $2 AND kind = 'contact'", [id, r.id]))[0];
      if (!l || l.status !== 'new') return err(ack, 'This request is no longer open.');
      await qx('UPDATE job_leads SET status = $1 WHERE id = $2', [p.accept === true ? 'accepted' : 'declined', id]);
      log('lead_' + (p.accept === true ? 'accepted' : 'declined'), u.nick, '#' + id); notifyLead(id); ack({ ok: true });
    });

    // ---- recruiter ----
    on('recruiter-register', async (u, p, ack) => {
      const name = str(p.name, 40).replace(/[^\p{L} .'\-]/gu, '').trim(), company = clean(str(p.company, 60), 60), phone = phoneOf(p.phone), city = clean(str(p.city, 40), 40);
      if (p.consent !== true) return err(ack, 'Please tick the box to agree.');
      if (name.length < 2) return err(ack, 'Enter your name.');
      if (company.length < 2) return err(ack, 'Enter your company name.');
      if (!phone) return err(ack, 'Enter a valid 10-digit mobile number. Only the LocalChat team sees it and may call to verify you.');
      if (city.length < 2) return err(ack, 'Enter your city.');
      if (!rate('rcr:' + u.ip, 3, 864e5)) return err(ack, 'Too many registrations from your network today.');
      const key = newKey();
      const r = await qx('INSERT INTO recruiters (at, name, company, phone, city, key_hash, ip, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [now(), name, company, phone, city, sha(key), u.ip, 'pending']);
      log('recruiter_register', u.nick, `#${r[0].id} ${company}`); ack({ ok: true, key });
    });

    on('recruiter-login', async (u, p, ack) => {
      if (!rate('rcl:' + u.ip, 20, 600e3)) return err(ack, 'Too many attempts. Please wait a few minutes.');
      const r = await recruiterByKey(p.key); if (!r) return err(ack, 'Recruiter key not recognised.');
      u.recruiter = r.status === 'approved' ? { id: r.id, name: r.name, company: r.company } : null;
      ack({ ok: true, status: r.status, name: r.name, company: r.company });
    });

    on('resumes', async (u, p, ack) => {   // browse approved resumes (approved recruiters only)
      if (!(await approvedRecruiter(u))) return err(ack, 'Log in with an approved recruiter account first.');
      if (!rate('rsl:' + u.recruiter.id, 40, 60e3)) return err(ack, 'Too many searches. Please wait a moment.');
      const f = p.filters || {}, where = ["status = 'approved'", 'expires > $1'], args = [now()];
      const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
      if (f.q) { const t = '%' + str(f.q, 40).toLowerCase() + '%'; args.push(t); where.push(`(LOWER(headline) LIKE $${args.length} OR LOWER(skills) LIKE $${args.length} OR LOWER(education) LIKE $${args.length})`); }
      if (f.city) add('LOWER(city) LIKE ?', '%' + str(f.city, 40).toLowerCase() + '%');
      if (f.jobtype && JOBTYPES.includes(f.jobtype)) add('jobtype = ?', f.jobtype);
      if (f.minExp !== '' && f.minExp != null && int(f.minExp) >= 0) add('exp >= ?', int(f.minExp));
      if (f.maxExp !== '' && f.maxExp != null && int(f.maxExp) >= 0) add('exp <= ?', int(f.maxExp));
      const rows = await q(`SELECT id, display_name, city, headline, skills, exp, education, summary, expected, jobtype, share_file, file_size, updated FROM resumes WHERE ${where.join(' AND ')} ORDER BY updated DESC LIMIT 30`, args);
      ack({ ok: true, resumes: rows.map(publicResume) });
    });

    on('resume-contact', async (u, p, ack) => {   // recruiter -> candidate request (the candidate must accept)
      if (!(await approvedRecruiter(u))) return err(ack, 'Log in with an approved recruiter account first.');
      const id = parseInt(p.resumeId), r = (await q("SELECT id FROM resumes WHERE id = $1 AND status = 'approved' AND expires > $2", [id, now()]))[0];
      if (!r) return err(ack, 'This resume is no longer available.');
      if (!rate('rct:' + u.recruiter.id, 15, 864e5)) return err(ack, 'You have reached the daily limit of contact requests.');
      const dup = await q("SELECT id FROM job_leads WHERE kind = 'contact' AND resume_id = $1 AND recruiter_id = $2 AND at > $3", [id, u.recruiter.id, new Date(Date.now() - 30 * 864e5).toISOString()]);
      if (dup.length) return err(ack, 'You have already sent a request to this candidate.');
      const l = await qx("INSERT INTO job_leads (at, kind, resume_id, job_id, recruiter_id, message, status) VALUES ($1,'contact',$2,NULL,$3,$4,'new') RETURNING id", [now(), id, u.recruiter.id, clean(str(p.message, 200), 200)]);
      log('lead_contact', u.recruiter.company, `resume #${id}`); notifyLead(l[0].id); ack({ ok: true });
    });

    on('recruiter-leads', async (u, p, ack) => {
      if (!(await approvedRecruiter(u))) return err(ack, 'Log in with an approved recruiter account first.');
      const rows = await q(`SELECT l.id, l.at, l.kind, l.status, l.message, l.resume_id, r.display_name, r.headline, r.share_file, r.file_size, j.title AS job
        FROM job_leads l LEFT JOIN resumes r ON r.id = l.resume_id LEFT JOIN jobs j ON j.id = l.job_id WHERE l.recruiter_id = $1 ORDER BY l.id DESC LIMIT 100`, [u.recruiter.id]);
      ack({ ok: true, leads: rows.map(l => ({ id: l.id, at: l.at, kind: l.kind, status: l.status, message: l.message, resumeId: l.resume_id, name: l.display_name, headline: l.headline, hasFile: !!(l.share_file && l.file_size), job: l.job })) });
    });

    // ---- job openings ----
    on('job-create', async (u, p, ack) => {
      if (!(await approvedRecruiter(u))) return err(ack, 'Log in with an approved recruiter account first.');
      const title = clean(str(p.title, 80), 80), descr = clean(str(p.descr, 800), 800), city = clean(str(p.city, 40), 40), exp = clean(str(p.exp, 30), 30), salary = clean(str(p.salary, 40), 40);
      if (title.length < 3) return err(ack, 'Enter the job title.');
      if (descr.length < 20) return err(ack, 'Describe the job (at least a couple of sentences).');
      if (city.length < 2) return err(ack, 'Enter the city.');
      if (!CATEGORIES.includes(p.category)) return err(ack, 'Choose a category.');
      if (!JOBTYPES.includes(p.jobtype)) return err(ack, 'Choose the job type.');
      if (SCAM.test(`${title} ${descr} ${salary}`)) return err(ack, 'Job posts that ask candidates to pay any fee or deposit are not allowed on LocalChat.');
      if (!rate('jbc:' + u.recruiter.id, 10, 864e5)) return err(ack, 'Daily job posting limit reached.');
      const status = AUTO_APPROVE_JOBS ? 'active' : 'pending';
      const r = await qx('INSERT INTO jobs (at, expires, recruiter_id, title, company, descr, city, category, jobtype, exp, salary, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id',
        [now(), addDays(JOB_DAYS), u.recruiter.id, title, u.recruiter.company, descr, city, p.category, p.jobtype, exp, salary, status]);
      log('job', u.recruiter.company, `#${r[0].id} ${title} (${status})`); if (status === 'active') matchJob(r[0].id); ack({ ok: true, id: r[0].id, status });
    });

    on('jobs', async (u, p, ack) => {   // everyone can browse live job openings
      const f = p.filters || {}, where = ["j.status = 'active'", 'j.expires > $1'], args = [now()];
      const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
      if (f.q) { args.push('%' + str(f.q, 40).toLowerCase() + '%'); where.push(`(LOWER(j.title) LIKE $${args.length} OR LOWER(j.company) LIKE $${args.length} OR LOWER(j.descr) LIKE $${args.length})`); }
      if (f.city) add('LOWER(j.city) LIKE ?', '%' + str(f.city, 40).toLowerCase() + '%');
      if (f.category && CATEGORIES.includes(f.category)) add('j.category = ?', f.category);
      if (f.jobtype && JOBTYPES.includes(f.jobtype)) add('j.jobtype = ?', f.jobtype);
      const rows = await q(`SELECT j.id, j.at, j.title, j.company, j.descr, j.city, j.category, j.jobtype, j.exp, j.salary, j.recruiter_id FROM jobs j WHERE ${where.join(' AND ')} ORDER BY j.id DESC LIMIT 40`, args);
      ack({ ok: true, jobs: rows.map(({ recruiter_id, ...j }) => ({ ...j, mine: !!(u.recruiter && u.recruiter.id === recruiter_id) })) });
    });

    on('job-mine', async (u, p, ack) => {
      if (!(await approvedRecruiter(u))) return err(ack, 'Log in with an approved recruiter account first.');
      const js = await q('SELECT id, at, expires, title, city, category, jobtype, status FROM jobs WHERE recruiter_id = $1 ORDER BY id DESC LIMIT 100', [u.recruiter.id]);
      const cnt = js.length ? await q(`SELECT job_id, COUNT(*) AS n FROM job_matches WHERE job_id IN (${ins(js.map(x => x.id))}) GROUP BY job_id`, js.map(x => x.id)) : [];   // only a count: who matched stays private
      ack({ ok: true, jobs: js.map(x => ({ ...x, matches: Number((cnt.find(c => c.job_id === x.id) || {}).n) || 0 })) });
    });

    on('job-update', async (u, p, ack) => {
      if (!(await approvedRecruiter(u))) return err(ack, 'Log in with an approved recruiter account first.');
      const st = ['filled', 'removed'].includes(p.status) ? p.status : null; if (!st) return err(ack, 'Invalid change.');
      await qx('UPDATE jobs SET status = $1 WHERE id = $2 AND recruiter_id = $3', [st, parseInt(p.id), u.recruiter.id]); ack({ ok: true });
    });

    on('job-apply', async (u, p, ack) => {   // a candidate with an approved resume applies to an opening
      const r = await resumeByKey(p.key); if (!r) return err(ack, 'Create your resume first (My resume tab).');
      if (r.status !== 'approved' || new Date(r.expires) < new Date()) return err(ack, r.status === 'pending' ? 'Your resume is still waiting for approval. You can apply once it is approved.' : 'Your resume is not live, so you cannot apply right now.');
      const jid = parseInt(p.jobId), j = (await q("SELECT id, recruiter_id FROM jobs WHERE id = $1 AND status = 'active' AND expires > $2", [jid, now()]))[0];
      if (!j) return err(ack, 'This job is no longer open.');
      if ((await q("SELECT id FROM job_leads WHERE kind = 'apply' AND resume_id = $1 AND job_id = $2", [r.id, jid])).length) return err(ack, 'You have already applied for this job.');
      if (!rate('apl:' + r.id, 10, 864e5)) return err(ack, 'Daily application limit reached.');
      const l = await qx("INSERT INTO job_leads (at, kind, resume_id, job_id, recruiter_id, message, status) VALUES ($1,'apply',$2,$3,$4,$5,'new') RETURNING id", [now(), r.id, jid, j.recruiter_id, clean(str(p.message, 200), 200)]);
      u.resumeId = r.id; log('lead_apply', u.nick, `job #${jid}`); notifyLead(l[0].id); ack({ ok: true });
    });

    on('job-report', async (u, p, ack) => {
      if (!rate('jrp:' + u.ip, 10, 864e5)) return err(ack, 'Too many reports today.');
      const label = p.kind === 'resume' ? 'RESUME' : 'JOB';
      await qx('INSERT INTO reports (at, by_nick, against_nick, against_ip, room, reason, evidence, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [now(), u.nick, `${label} #${parseInt(p.id)}`, '', u.room, str(p.reason, 200), '', 'open']);
      log('report', u.nick, `against ${label} #${parseInt(p.id)}`); ack({ ok: true });
    });
  };

  return { attach, notifyResume, notifyLead, fileOf, matchJob, matchResume, CATEGORIES, JOBTYPES };
};
