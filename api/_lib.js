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
      await sql`CREATE TABLE IF NOT EXISTS ta_records (
        user_id TEXT NOT NULL REFERENCES ta_users(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        type TEXT NOT NULL,
        data JSONB NOT NULL,
        updated_at BIGINT NOT NULL,
        deleted BOOLEAN NOT NULL DEFAULT FALSE,
        seq BIGINT NOT NULL DEFAULT nextval('ta_seq'),
        PRIMARY KEY (user_id, id))`;
      await sql`CREATE INDEX IF NOT EXISTS ta_records_seq ON ta_records (user_id, seq)`;
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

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
