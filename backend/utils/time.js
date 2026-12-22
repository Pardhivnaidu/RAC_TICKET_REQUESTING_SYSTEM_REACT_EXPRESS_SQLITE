/** SQLite datetime('now') format: 'YYYY-MM-DD HH:MM:SS' in UTC. */
export function sqliteNow() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function sqliteAfter(seconds) {
  return new Date(Date.now() + seconds * 1000).toISOString().replace('T', ' ').slice(0, 19);
}
