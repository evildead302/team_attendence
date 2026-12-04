// Shared server code (files starting with _ are not public routes on Vercel)
import { neon } from '@neondatabase/serverless';
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

let client;
export function sql(strings, ...values) {
  if (!client) client = neon(process.env.DATABASE_URL);
  return client(strings, ...values);
}

let ready;
export function ensureSchema() {
  if (!ready) {
    ready = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS ta_users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        token_version INT NOT NULL DEFAULT 1,
        data_epoch INT NOT NULL DEFAULT 1,
        failed_logins INT NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
      await sql`CREATE SEQUENCE IF NOT EXISTS ta_seq`;
      await sql`ALTER TABLE ta_users ADD COLUMN IF NOT EXISTS sup_name TEXT NOT NULL DEFAULT ''`;
      await sql`ALTER TABLE ta_users ADD COLUMN IF NOT EXISTS sup_sap TEXT NOT NULL DEFAULT ''`;
      await sql`CREATE TABLE IF NOT EXISTS ta_attendance (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES ta_users(id) ON DELETE CASCADE,
        employee_id TEXT, att_date DATE, sap_id TEXT, name TEXT, craft TEXT, location TEXT, shift TEXT,
        status TEXT, ot_hours NUMERIC(5,2), supervisor_name TEXT, supervisor_sap TEXT,
        updated_at BIGINT NOT NULL, deleted BOOLEAN NOT NULL DEFAULT FALSE,
        seq BIGINT NOT NULL DEFAULT nextval('ta_seq'),
        PRIMARY KEY (user_id, id))`;
      await sql`ALTER TABLE ta_attendance ADD COLUMN IF NOT EXISTS emp_left BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`CREATE INDEX IF NOT EXISTS ta_attendance_seq ON ta_attendance (user_id, seq)`;
      await sql`CREATE INDEX IF NOT EXISTS ta_attendance_day ON ta_attendance (user_id, att_date, employee_id)`;
      // version 2 had list tables; craft and location are now read from the data
      await sql`DROP TABLE IF EXISTS ta_crafts, ta_locations`;
      await moveOldData();
      await retireEmployeeTable();
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

// Version 1 kept everything in one table (ta_records). Copy it into the new tables once.
// The old table is renamed to ta_records_backup, not dropped.
async function moveOldData() {
  const [{ old }] = await sql`SELECT to_regclass('ta_records') IS NOT NULL AS old`;
  if (!old) return;
  await sql`INSERT INTO ta_attendance (id, user_id, employee_id, att_date, sap_id, name, craft, location, shift, status, ot_hours, supervisor_name, supervisor_sap, updated_at, deleted)
    SELECT r.id, r.user_id, r.data->>'empId', (r.data->>'date')::date, e.data->>'sap', e.data->>'name', r.data->>'craft',
      r.data->>'location', r.data->>'shift', r.data->>'status', (r.data->>'ot')::numeric, '', '', r.updated_at, r.deleted
    FROM ta_records r LEFT JOIN ta_records e ON e.user_id = r.user_id AND e.id = r.data->>'empId'
    WHERE r.type = 'att' ON CONFLICT DO NOTHING`;
  await sql`UPDATE ta_attendance a SET emp_left = TRUE FROM ta_records e
    WHERE e.type = 'emp' AND e.data->>'active' = 'false' AND a.user_id = e.user_id AND a.employee_id = e.id
      AND a.att_date = (SELECT MAX(att_date) FROM ta_attendance b WHERE b.user_id = a.user_id AND b.employee_id = a.employee_id)`;
  await sql`ALTER TABLE ta_records RENAME TO ta_records_backup`;
}

// Versions 2 and 3 had an employee table. Keep the "left" mark on the latest entry, then set the table aside.
async function retireEmployeeTable() {
  const [{ old }] = await sql`SELECT to_regclass('ta_employees') IS NOT NULL AS old`;
  if (!old) return;
  await sql`UPDATE ta_attendance a SET emp_left = TRUE, seq = nextval('ta_seq') FROM ta_employees e
    WHERE e.active = FALSE AND NOT e.deleted AND a.user_id = e.user_id AND a.employee_id = e.id
      AND a.att_date = (SELECT MAX(att_date) FROM ta_attendance b WHERE b.user_id = a.user_id AND b.employee_id = a.employee_id)`;
  await sql`ALTER TABLE ta_employees RENAME TO ta_employees_backup`;
}

export const profile = u => ({ supName: u.sup_name || '', supSap: u.sup_sap || '' });

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 16) throw new HttpError(500, 'Server is not set up: JWT_SECRET is missing or shorter than 16 characters');
  return s;
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}
export async function checkPassword(password, stored) {
  const [salt, hex] = String(stored).split(':');
  const key = await scryptAsync(String(password), Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(key, Buffer.from(hex, 'hex'));
}

const sign = body => createHmac('sha256', secret()).update(body).digest('base64url');
export function makeToken(user) {
  const body = Buffer.from(JSON.stringify({ uid: user.id, v: user.token_version, exp: Date.now() + 30 * 86400000 })).toString('base64url');
  return `${body}.${sign(body)}`;
}

export async function requireUser(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
  const [body, mac] = token.split('.');
  const expired = new HttpError(401, 'Session expired. Please log in again.', 'TOKEN_EXPIRED');
  if (!body || !mac) throw expired;
  const good = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (good.length !== given.length || !timingSafeEqual(good, given)) throw expired;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  if (p.exp < Date.now()) throw expired;
  const rows = await sql`SELECT * FROM ta_users WHERE id = ${p.uid}`;
  if (!rows.length) throw new HttpError(401, 'This account was deleted', 'ACCOUNT_DELETED');
  if (rows[0].token_version !== p.v) throw expired;
  return rows[0];
}

export function route(fn) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await ensureSchema();
      res.status(200).json({ success: true, ...(await fn(req)) });
    } catch (e) {
      if (!(e instanceof HttpError)) console.error('API error:', e.message);
      res.status(e.status || 500).json({ success: false, message: e instanceof HttpError ? e.message : 'Server error. Please try again.', code: e.code });
    }
  };
}
