import { parsePagination, paginationMeta, likePattern } from '../utils/pagination.js';

/**
 * Record a supervisor action in SQLite (single source of truth).
 * Called outside booking IMMEDIATE transactions to avoid nested write locks.
 */
export function logAudit(db, { actor, action, entityType, entityId = null, details = {} }) {
  const detailText = typeof details === 'string' ? details : JSON.stringify(details ?? {});
  db.prepare(`
    INSERT INTO audit_logs (actor_id, actor_email, action, entity_type, entity_id, details)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    actor?.id ?? null,
    actor?.email ?? 'system',
    action,
    entityType,
    entityId ?? null,
    detailText
  );
}

function formatRow(row) {
  let parsedDetails = row.details;
  try { parsedDetails = row.details ? JSON.parse(row.details) : {}; } catch { /* keep raw */ }
  return { ...row, details: parsedDetails };
}

export function listAuditLogs(db, query = {}) {
  const pagination = parsePagination(query);
  const where = [];
  const params = [];

  if (query.q) {
    where.push(`(LOWER(actor_email) LIKE ? OR LOWER(action) LIKE ? OR LOWER(entity_type) LIKE ? OR LOWER(COALESCE(details, '')) LIKE ? OR CAST(entity_id AS TEXT) LIKE ?)`);
    const p = likePattern(query.q);
    params.push(p, p, p, p, p);
  }
  if (query.action) {
    where.push('action = ?');
    params.push(String(query.action).toUpperCase());
  }
  if (query.entityType) {
    where.push('entity_type = ?');
    params.push(String(query.entityType).toUpperCase());
  }
  if (query.actor) {
    where.push('LOWER(actor_email) LIKE ?');
    params.push(likePattern(query.actor));
  }
  if (query.from) {
    where.push('created_at >= ?');
    params.push(String(query.from));
  }
  if (query.to) {
    where.push('created_at <= ?');
    params.push(String(query.to));
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM audit_logs ${clause}`).get(...params).c;
  const rows = db.prepare(`
    SELECT * FROM audit_logs ${clause}
    ORDER BY id DESC LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset).map(formatRow);

  return { logs: rows, pagination: paginationMeta(total, pagination) };
}

export function findAuditLogsForEntity(db, entityType, entityId) {
  return db.prepare(`
    SELECT * FROM audit_logs WHERE entity_type = ? AND entity_id = ?
    ORDER BY id DESC LIMIT 50
  `).all(entityType, entityId).map(formatRow);
}
