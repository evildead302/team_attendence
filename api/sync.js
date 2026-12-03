// GET /api/sync?after=SEQ   -> changes from cloud
// POST /api/sync            -> save changes to cloud (latest record wins)
import { sql, route, HttpError, requireUser } from './_lib.js';

const TYPES = ['emp', 'craft', 'loc', 'att'];
const PAGE = 1000;

export default route(async req => {
  const user = await requireUser(req);
  const epoch = user.data_epoch;

  if (req.method === 'GET') {
    const after = Math.max(0, Math.floor(Number(req.query.after) || 0));
    const rows = await sql`SELECT data, updated_at, deleted, seq FROM ta_records
      WHERE user_id = ${user.id} AND seq > ${after} ORDER BY seq LIMIT ${PAGE}`;
    return {
      epoch,
      records: rows.map(r => ({ ...r.data, updatedAt: Number(r.updated_at), deleted: r.deleted, dirty: 0 })),
      cursor: rows.length ? Number(rows[rows.length - 1].seq) : after,
      more: rows.length === PAGE
    };
  }

  if (req.method === 'POST') {
    const list = req.body?.records;
    if (!Array.isArray(list) || list.length > 500) throw new HttpError(400, 'Invalid records');
    if (req.body.epoch !== epoch) return { epoch, saved: 0 };
    const rows = new Map();
    for (const r of list) {
      const ok = r && typeof r.id === 'string' && r.id.length <= 120 && r.id.endsWith(`_${user.id}`)
        && TYPES.includes(r.type) && Number.isSafeInteger(r.updatedAt) && JSON.stringify(r).length <= 2000;
      if (!ok) throw new HttpError(400, 'Invalid record');
      const { updatedAt, deleted, dirty, ...data } = r;
      rows.set(r.id, { id: r.id, type: r.type, data, updated_at: updatedAt, deleted: !!deleted });
    }
    if (rows.size) {
      await sql`
        INSERT INTO ta_records (user_id, id, type, data, updated_at, deleted)
        SELECT ${user.id}, x.id, x.type, x.data, x.updated_at, x.deleted
        FROM jsonb_to_recordset(${JSON.stringify([...rows.values()])}::jsonb)
          AS x(id TEXT, type TEXT, data JSONB, updated_at BIGINT, deleted BOOLEAN)
        ON CONFLICT (user_id, id) DO UPDATE SET
          data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, deleted = EXCLUDED.deleted, seq = nextval('ta_seq')
        WHERE EXCLUDED.updated_at > ta_records.updated_at`;
    }
    return { epoch, saved: rows.size };
  }
  throw new HttpError(405, 'Method not allowed');
});
