// POST /api/auth?action=register | login
import { randomBytes } from 'node:crypto';
import { sql, route, HttpError, hashPassword, checkPassword, makeToken, profile } from './_lib.js';

const CHARS = '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function newUserId() {
  let n = Date.now(), s = '';
  while (n > 0) { s = CHARS[n % 61] + s; n = Math.floor(n / 61); }
  for (const b of randomBytes(4)) s += CHARS[b % 61];
  return s;
}
const reply = user => ({ token: makeToken(user), user: { id: user.id, email: user.email, ...profile(user) } });

export default route(async req => {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password) throw new HttpError(400, 'Enter a valid email and password');

  if (req.query.action === 'register') {
    if (process.env.ALLOW_REGISTRATION === 'false') throw new HttpError(403, 'Registration is closed');
    if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Password must be at least 8 characters');
    const hash = await hashPassword(password);
    const supName = String(req.body.supName || '').trim().slice(0, 80);
    const supSap = String(req.body.supSap || '').trim().slice(0, 30);
    const rows = await sql`
      INSERT INTO ta_users (id, email, password_hash, sup_name, sup_sap) VALUES (${newUserId()}, ${email}, ${hash}, ${supName}, ${supSap})
      ON CONFLICT (email) DO NOTHING RETURNING *`;
    if (!rows.length) throw new HttpError(409, 'An account with this email already exists');
    return reply(rows[0]);
  }

  if (req.query.action === 'login') {
    const wrong = new HttpError(401, 'Wrong email or password');
    const [user] = await sql`SELECT * FROM ta_users WHERE email = ${email}`;
    if (!user) throw wrong;
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      throw new HttpError(429, 'Too many wrong attempts. Try again after 15 minutes.');
    }
    if (!(await checkPassword(password, user.password_hash))) {
      await sql`UPDATE ta_users SET
        locked_until = CASE WHEN failed_logins >= 9 THEN NOW() + INTERVAL '15 minutes' ELSE locked_until END,
        failed_logins = CASE WHEN failed_logins >= 9 THEN 0 ELSE failed_logins + 1 END
        WHERE id = ${user.id}`;
      throw wrong;
    }
    await sql`UPDATE ta_users SET failed_logins = 0, locked_until = NULL WHERE id = ${user.id}`;
    return reply(user);
  }
  throw new HttpError(400, 'Unknown action');
});
