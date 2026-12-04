// GET /api/sync?after=SEQ   -> changes of the last 45 days from cloud
// POST /api/sync            -> save attendance and name / SAP ID corrections (latest record wins)
import { sql, route, HttpError, requireUser, profile } from './_lib.js';

const KEEP_DAYS = 45;
const PAGE = 1000;
const text = (v, n = 100) => String(v ?? '').slice(0, n);

// phone record -> table columns
function toRow(r) {
  const ot = Number(r.ot) || 0;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !['P', 'A'].includes(r.status) || ot < 0 || ot > 24) throw new HttpError(400, 'Invalid attendance entry');
  return { id: r.id, employee_id: text(r.empId, 120), att_date: r.date, sap_id: text(r.sap, 30), name: text(r.name, 80), craft: text(r.craft, 60), location: text(r.location),
    shift: text(r.shift, 10), status: r.status, ot_hours: ot, supervisor_name: text(r.byName, 80), supervisor_sap: text(r.bySap, 30),
    emp_left: r.left === true, updated_at: r.updatedAt, deleted: !!r.deleted };
}

async function save(uid, rows) {
  await sql`INSERT INTO ta_attendance (user_id, id, employee_id, att_date, sap_id, name, craft, location, shift, status, ot_hours, supervisor_name, supervisor_sap, emp_left, updated_at, deleted)
    SELECT ${uid}, x.* FROM jsonb_to_recordset(${rows}::jsonb)
      AS x(id TEXT, employee_id TEXT, att_date DATE, sap_id TEXT, name TEXT, craft TEXT, location TEXT, shift TEXT, status TEXT, ot_hours NUMERIC, supervisor_name TEXT, supervisor_sap TEXT, emp_left BOOLEAN, updated_at BIGINT, deleted BOOLEAN)
    ON CONFLICT (user_id, id) DO UPDATE SET employee_id = EXCLUDED.employee_id, att_date = EXCLUDED.att_date, sap_id = EXCLUDED.sap_id, name = EXCLUDED.name,
      craft = EXCLUDED.craft, location = EXCLUDED.location, shift = EXCLUDED.shift, status = EXCLUDED.status, ot_hours = EXCLUDED.ot_hours,
      supervisor_name = EXCLUDED.supervisor_name, supervisor_sap = EXCLUDED.supervisor_sap, emp_left = EXCLUDED.emp_left,
      updated_at = EXCLUDED.updated_at, deleted = EXCLUDED.deleted, seq = nextval('ta_seq')
    WHERE EXCLUDED.updated_at > ta_attendance.updated_at`;
  // one entry per person per date: if two exist (two phones, or an old date not downloaded), the latest wins
  await sql`UPDATE ta_attendance a SET deleted = TRUE, seq = nextval('ta_seq')
    FROM jsonb_to_recordset(${rows}::jsonb) AS x(employee_id TEXT, att_date DATE)
    WHERE a.user_id = ${uid} AND a.employee_id = x.employee_id AND a.att_date = x.att_date AND NOT a.deleted
      AND EXISTS (SELECT 1 FROM ta_attendance b WHERE b.user_id = a.user_id AND b.employee_id = a.employee_id AND b.att_date = a.att_date
        AND NOT b.deleted AND (b.updated_at, b.id) > (a.updated_at, a.id))`;
}

// A corrected name or SAP ID must reach every old entry, including those older than the phone downloads
async function correct(uid, list) {
  for (const c of list) {
    const sap = text(c?.sap, 30), name = text(c?.name, 80);
    if (!sap || !name || typeof c.empId !== 'string' || !Number.isSafeInteger(c.at)) throw new HttpError(400, 'Invalid correction');
    await sql`UPDATE ta_attendance SET sap_id = ${sap}, name = ${name}, updated_at = ${c.at}, seq = nextval('ta_seq')
      WHERE user_id = ${uid} AND employee_id = ${c.empId} AND updated_at < ${c.at}`;
  }
}

export default route(async req => {
  const user = await requireUser(req);
  const epoch = user.data_epoch;

  if (req.method === 'GET') {
    const after = Math.max(0, Math.floor(Number(req.query.after) || 0));
    const rows = await sql`SELECT *, to_char(att_date, 'YYYY-MM-DD') AS day FROM ta_attendance
      WHERE user_id = ${user.id} AND seq > ${after} AND att_date >= CURRENT_DATE - ${KEEP_DAYS}::int
      ORDER BY seq LIMIT ${PAGE}`;
    return {
      epoch,
      profile: profile(user),
      records: rows.map(r => ({ id: r.id, type: 'att', empId: r.employee_id, date: r.day, sap: r.sap_id, name: r.name, craft: r.craft, location: r.location,
        shift: r.shift, status: r.status, ot: Number(r.ot_hours), byName: r.supervisor_name, bySap: r.supervisor_sap, left: r.emp_left,
        updatedAt: Number(r.updated_at), deleted: r.deleted, dirty: 0 })),
      cursor: rows.length ? Number(rows[rows.length - 1].seq) : after,
      more: rows.length === PAGE
    };
  }

  if (req.method === 'POST') {
    const list = req.body?.records;
    const fixes = req.body?.corrections || [];
    if (!Array.isArray(list) || list.length > 500 || !Array.isArray(fixes) || fixes.length > 200) throw new HttpError(400, 'Invalid records');
    if (req.body.epoch !== epoch) return { epoch, saved: 0 };
    const rows = new Map();
    for (const r of list) {
      if (r && r.type !== 'att') continue; // sent by an older app version
      const ok = r && typeof r.id === 'string' && r.id.length <= 120 && r.id.endsWith(`_${user.id}`) && Number.isSafeInteger(r.updatedAt);
      if (!ok) throw new HttpError(400, 'Invalid record');
      rows.set(r.id, toRow(r));
    }
    await correct(user.id, fixes);
    if (rows.size) await save(user.id, JSON.stringify([...rows.values()]));
    return { epoch, saved: rows.size };
  }
  throw new HttpError(405, 'Method not allowed');
});
