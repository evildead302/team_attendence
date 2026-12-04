// POST /api/account?action=profile | change-password | delete-data | delete-account
import { sql, route, HttpError, requireUser, hashPassword, checkPassword, makeToken, profile } from './_lib.js';

export default route(async req => {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const user = await requireUser(req);
  if (req.query.action === 'profile') {
    const name = String(req.body?.supName || '').trim().slice(0, 80);
    const sap = String(req.body?.supSap || '').trim().slice(0, 30);
    if (!name || !sap) throw new HttpError(400, 'Enter your name and SAP ID');
    const [u] = await sql`UPDATE ta_users SET sup_name = ${name}, sup_sap = ${sap} WHERE id = ${user.id} RETURNING *`;
    return { profile: profile(u) };
  }

  const password = String(req.body?.password || '');
  // 400, not 401: a wrong password here must not look like an expired login
  if (!password || !(await checkPassword(password, user.password_hash))) throw new HttpError(400, 'Current password is wrong');

  switch (req.query.action) {
    case 'change-password': {
      const next = String(req.body.newPassword || '');
      if (next.length < 8 || next.length > 200) throw new HttpError(400, 'New password must be at least 8 characters');
      const [u] = await sql`UPDATE ta_users SET password_hash = ${await hashPassword(next)}, token_version = token_version + 1
        WHERE id = ${user.id} RETURNING *`;
      return { token: makeToken(u) };
    }
    case 'delete-data': {
      const [old] = await sql`SELECT to_regclass('ta_records_backup') IS NOT NULL AS records,
        to_regclass('ta_employees_backup') IS NOT NULL AS employees`;
      if (old.records) await sql`DELETE FROM ta_records_backup WHERE user_id = ${user.id}`;
      if (old.employees) await sql`DELETE FROM ta_employees_backup WHERE user_id = ${user.id}`;
      // one statement, so both happen or neither
      const [u] = await sql`
        WITH a AS (DELETE FROM ta_attendance WHERE user_id = ${user.id})
        UPDATE ta_users SET data_epoch = data_epoch + 1 WHERE id = ${user.id} RETURNING data_epoch`;
      return { epoch: u.data_epoch };
    }
    case 'delete-account':
      await sql`DELETE FROM ta_users WHERE id = ${user.id}`;
      return {};
    default:
      throw new HttpError(400, 'Unknown action');
  }
});
