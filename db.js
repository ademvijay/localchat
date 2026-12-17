// Database layer. Uses PostgreSQL via DATABASE_URL. Without it, falls back to a temporary in-memory DB (for local testing only).
let pool;
const isMem = !process.env.DATABASE_URL;   // the in-memory test DB (pg-mem) corrupts raw binary, so media is base64-encoded there
if (!isMem) {
  const { Pool } = require('pg');
  const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
  // DATABASE_SSL_VERIFY=1 makes the app verify the database server's certificate (recommended on Neon / Supabase). Off by default so existing setups keep working.
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: local ? false : { rejectUnauthorized: process.env.DATABASE_SSL_VERIFY === '1' } });
} else {
  console.warn('WARNING: DATABASE_URL not set. Using a temporary in-memory database; data is lost on restart.');
  const { newDb } = require('pg-mem');
  pool = new (newDb().adapters.createPg().Pool)();
}

// q: never throws (logs and returns []), good for reads/logging.  qx: throws, use where a failed write must be reported.
const q = async (sql, p = []) => {
  try { return (await pool.query(sql, p)).rows; }
  catch (e) { console.error('DB error:', e.message); return []; }
};
const qx = async (sql, p = []) => (await pool.query(sql, p)).rows;

const log = (type, actor, detail = '') => {
  console.log(`[${type}] ${actor} ${detail}`);
  return q('INSERT INTO logs (at, type, actor, detail) VALUES ($1,$2,$3,$4)',
    [new Date().toISOString(), type, String(actor).slice(0, 40), String(detail).slice(0, 500)]);
};

const TABLES = [
  'CREATE TABLE IF NOT EXISTS sessions (id SERIAL PRIMARY KEY, nick TEXT, age INTEGER, gender TEXT, ip TEXT, ua TEXT, room TEXT, login_at TIMESTAMPTZ, logout_at TIMESTAMPTZ)',
  'CREATE TABLE IF NOT EXISTS logs (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, type TEXT, actor TEXT, detail TEXT)',
  'CREATE TABLE IF NOT EXISTS reports (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, by_nick TEXT, against_nick TEXT, against_ip TEXT, room TEXT, reason TEXT, evidence TEXT, status TEXT)',
  'CREATE TABLE IF NOT EXISTS bans (ip TEXT PRIMARY KEY, reason TEXT, at TIMESTAMPTZ)',
  // ---- marketplace / real estate / travel ----
  // Registered sellers & property posters. phone + upi are private (admin only). key_hash = sha256 of the secret seller key.
  'CREATE TABLE IF NOT EXISTS posters (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, name TEXT, phone TEXT, city TEXT, upi TEXT, key_hash TEXT, ip TEXT, status TEXT)',
  // kind = item | property ; status = pending | active | sold | removed
  'CREATE TABLE IF NOT EXISTS listings (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, expires TIMESTAMPTZ, poster_id INTEGER, kind TEXT, title TEXT, descr TEXT, price INTEGER, city TEXT, category TEXT, meta TEXT, status TEXT)',
  // photos/videos stored in the database (kept small: images ~300 KB, videos <= 5 MB)
  'CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, at TIMESTAMPTZ, poster_id INTEGER, listing_id INTEGER, mime TEXT, size INTEGER, data BYTEA)',
  // status = awaiting_payment | payment_submitted | paid | settled | cancelled
  'CREATE TABLE IF NOT EXISTS orders (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, ref TEXT, listing_id INTEGER, poster_id INTEGER, buyer_nick TEXT, buyer_ip TEXT, amount INTEGER, fee INTEGER, utr TEXT, status TEXT, payout_ref TEXT, note TEXT)',
  'CREATE TABLE IF NOT EXISTS enquiries (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, listing_id INTEGER, nick TEXT, ip TEXT, phone TEXT, message TEXT, status TEXT)',
  // status = new | grouped | contacted | closed
  // ---- Jobs & Careers ----
  // status = pending | approved | rejected | hidden. phone is private (admin only). file = optional PDF resume (BYTEA).
  'CREATE TABLE IF NOT EXISTS resumes (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, updated TIMESTAMPTZ, expires TIMESTAMPTZ, key_hash TEXT, ip TEXT, name TEXT, display_name TEXT, phone TEXT, city TEXT, headline TEXT, skills TEXT, exp INTEGER, education TEXT, summary TEXT, expected TEXT, jobtype TEXT, share_file INTEGER, file BYTEA, file_size INTEGER, file_hash TEXT, status TEXT, note TEXT, alerts INTEGER DEFAULT 1)',
  'CREATE TABLE IF NOT EXISTS recruiters (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, name TEXT, company TEXT, phone TEXT, city TEXT, key_hash TEXT, ip TEXT, status TEXT)',
  // status = pending | active | filled | removed
  'CREATE TABLE IF NOT EXISTS jobs (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, expires TIMESTAMPTZ, recruiter_id INTEGER, title TEXT, company TEXT, descr TEXT, city TEXT, category TEXT, jobtype TEXT, exp TEXT, salary TEXT, status TEXT)',
  // kind = contact (recruiter asks a candidate) | apply (candidate applies to a job); status = new | accepted | declined | connected | closed
  'CREATE TABLE IF NOT EXISTS job_leads (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, kind TEXT, resume_id INTEGER, job_id INTEGER, recruiter_id INTEGER, message TEXT, status TEXT)',
  // a job that matches a candidate's skills (one row per candidate and job); seen = 0 until the candidate opens the list
  'CREATE TABLE IF NOT EXISTS job_matches (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, resume_id INTEGER, job_id INTEGER, score INTEGER, reason TEXT, seen INTEGER)',
  'CREATE TABLE IF NOT EXISTS trips (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, ref TEXT, nick TEXT, age INTEGER, gender TEXT, ip TEXT, destination TEXT, start_date TEXT, end_date TEXT, people INTEGER, budget TEXT, notes TEXT, phone TEXT, status TEXT, group_name TEXT, admin_note TEXT)'
];
// Changes to tables that may already exist in an older database (CREATE TABLE IF NOT EXISTS would not add them). Safe to run every start.
const MIGRATIONS = ['ALTER TABLE resumes ADD COLUMN IF NOT EXISTS alerts INTEGER DEFAULT 1'];
const init = async () => {
  for (const t of TABLES) await pool.query(t);
  for (const m of MIGRATIONS) { try { await pool.query(m); } catch (e) { console.error('Migration skipped:', e.message); } }
};

// Delete records older than N days (set RETENTION_DAYS; check Indian legal retention rules before lowering).
// Orders are NOT purged (they are accounting records). Listings are removed when they expire.
const purge = async days => {
  const cutoff = new Date(Date.now() - days * 864e5).toISOString();
  const nowIso = new Date().toISOString(), dayAgo = new Date(Date.now() - 864e5).toISOString();
  await Promise.all([['sessions', 'login_at'], ['logs', 'at'], ['reports', 'at'], ['enquiries', 'at'], ['trips', 'at'], ['job_leads', 'at']]
    .map(([t, c]) => q(`DELETE FROM ${t} WHERE ${c} < $1`, [cutoff])));
  await q('DELETE FROM listings WHERE expires < $1', [nowIso]);
  await q('DELETE FROM resumes WHERE expires < $1', [nowIso]);   // resumes and job openings expire on their own
  await q('DELETE FROM jobs WHERE expires < $1', [nowIso]);
  await q('DELETE FROM job_matches WHERE job_id NOT IN (SELECT id FROM jobs) OR resume_id NOT IN (SELECT id FROM resumes)');
  await q('DELETE FROM media WHERE listing_id IS NOT NULL AND listing_id NOT IN (SELECT id FROM listings)');
  await q('DELETE FROM media WHERE listing_id IS NULL AND at < $1', [dayAgo]);   // abandoned uploads
};
module.exports = { q, qx, log, init, purge, isMem };
