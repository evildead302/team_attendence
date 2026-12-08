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
      await removeOldTables();
      await sql`CREATE TABLE IF NOT EXISTS ta_users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        sap_id TEXT NOT NULL DEFAULT '',
        token_version INT NOT NULL DEFAULT 1,
        data_epoch INT NOT NULL DEFAULT 1,
        failed_logins INT NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
      await renameUserColumns();
      await sql`CREATE SEQUENCE IF NOT EXISTS ta_seq`;
      await sql`CREATE TABLE IF NOT EXISTS ta_attendance (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES ta_users(id) ON DELETE CASCADE,
        att_date DATE, sap_id TEXT, name TEXT, craft TEXT, location TEXT, shift TEXT,
        status TEXT, ot_hours NUMERIC(5,2), emp_left BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ(3) NOT NULL, deleted BOOLEAN NOT NULL DEFAULT FALSE,
        seq BIGINT NOT NULL DEFAULT nextval('ta_seq'),
        PRIMARY KEY (user_id, id))`;
      // earlier versions stored the time as a plain number (milliseconds); now it is a real date and time
      await sql`DO $$ BEGIN
        IF (SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema()
            AND table_name = 'ta_attendance' AND column_name = 'updated_at') = 'bigint' THEN
          ALTER TABLE ta_attendance ALTER COLUMN updated_at TYPE TIMESTAMPTZ(3) USING to_timestamp(updated_at / 1000.0);
        END IF; END $$`;
      await sql`CREATE INDEX IF NOT EXISTS ta_attendance_seq ON ta_attendance (user_id, seq)`;
      await sql`CREATE INDEX IF NOT EXISTS ta_attendance_sap_day ON ta_attendance (user_id, att_date, upper(sap_id))`;
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

// Tables of earlier test versions are removed with their data (logins are kept).
async function removeOldTables() {
  await sql`DROP TABLE IF EXISTS ta_records, ta_records_backup, ta_employees, ta_employees_backup, ta_crafts, ta_locations`;
  const [{ old }] = await sql`SELECT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'ta_attendance' AND column_name = 'employee_id') AS old`;
  if (old) await sql`DROP TABLE ta_attendance`;
}

// Earlier versions called the user's own name and SAP ID sup_name / sup_sap
async function renameUserColumns() {
  await sql`ALTER TABLE ta_users ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ta_users ADD COLUMN IF NOT EXISTS sap_id TEXT NOT NULL DEFAULT ''`;
  const [{ old }] = await sql`SELECT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'ta_users' AND column_name = 'sup_name') AS old`;
  if (!old) return;
  await sql`UPDATE ta_users SET name = sup_name, sap_id = sup_sap WHERE name = ''`;
  await sql`ALTER TABLE ta_users DROP COLUMN sup_name, DROP COLUMN sup_sap`;
}

export const profile = u => ({ name: u.name || '', sapId: u.sap_id || '' });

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
