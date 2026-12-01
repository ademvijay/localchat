// Database layer. Uses PostgreSQL via DATABASE_URL. Without it, falls back to a temporary in-memory DB (for local testing only).
let pool;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: local ? false : { rejectUnauthorized: false } });
} else {
  console.warn('WARNING: DATABASE_URL not set. Using a temporary in-memory database; data is lost on restart.');
  const { newDb } = require('pg-mem');
  pool = new (newDb().adapters.createPg().Pool)();
}

const q = async (sql, p = []) => {
  try { return (await pool.query(sql, p)).rows; }
  catch (e) { console.error('DB error:', e.message); return []; }
};

const log = (type, actor, detail = '') => {
  console.log(`[${type}] ${actor} ${detail}`);
  return q('INSERT INTO logs (at, type, actor, detail) VALUES ($1,$2,$3,$4)',
    [new Date().toISOString(), type, String(actor).slice(0, 40), String(detail).slice(0, 500)]);
};

const TABLES = [
  'CREATE TABLE IF NOT EXISTS sessions (id SERIAL PRIMARY KEY, nick TEXT, age INTEGER, gender TEXT, ip TEXT, ua TEXT, room TEXT, login_at TIMESTAMPTZ, logout_at TIMESTAMPTZ)',
  'CREATE TABLE IF NOT EXISTS logs (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, type TEXT, actor TEXT, detail TEXT)',
  'CREATE TABLE IF NOT EXISTS reports (id SERIAL PRIMARY KEY, at TIMESTAMPTZ, by_nick TEXT, against_nick TEXT, against_ip TEXT, room TEXT, reason TEXT, evidence TEXT, status TEXT)',
  'CREATE TABLE IF NOT EXISTS bans (ip TEXT PRIMARY KEY, reason TEXT, at TIMESTAMPTZ)'
];
const init = async () => { for (const t of TABLES) await pool.query(t); };

// Delete records older than N days (set RETENTION_DAYS; check Indian legal retention rules before lowering).
const purge = days => {
  const cutoff = new Date(Date.now() - days * 864e5).toISOString();
  return Promise.all([['sessions', 'login_at'], ['logs', 'at'], ['reports', 'at']]
    .map(([t, c]) => q(`DELETE FROM ${t} WHERE ${c} < $1`, [cutoff])));
};
module.exports = { q, log, init, purge };
