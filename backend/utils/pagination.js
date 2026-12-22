export function parsePagination(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const rawSize = Number.parseInt(query.pageSize, 10) || 25;
  const pageSize = Math.min(100, Math.max(1, rawSize));
  return { page, pageSize, offset: (page - 1) * pageSize, limit: pageSize };
}

export function paginationMeta(total, { page, pageSize }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return { total, page, pageSize, totalPages, hasMore: page < totalPages };
}

export function paginateRows(rows, pagination) {
  return rows.slice(pagination.offset, pagination.offset + pagination.limit);
}

/** Case-insensitive LIKE search across one or more SQL expressions. */
export function likePattern(value) {
  return `%${String(value ?? '').trim().toLowerCase()}%`;
}
