const editLockLifetimeMs = 30 * 60_000;

function pruneExpiredEditLocks(db, scope, targetId, now = new Date()) {
  db.prepare('DELETE FROM panel_edit_locks WHERE scope = ? AND target_id = ? AND expires_at <= ?')
    .run(scope, targetId, now.toISOString());
}

function acquireEditLock(db, scope, targetId, actorId, now = new Date()) {
  pruneExpiredEditLocks(db, scope, targetId, now);
  const existing = db.prepare(
    'SELECT actor_id, expires_at FROM panel_edit_locks WHERE scope = ? AND target_id = ?',
  ).get(scope, targetId);
  const expiresAt = new Date(now.getTime() + editLockLifetimeMs).toISOString();
  if (existing && existing.actor_id !== actorId) {
    return { acquired: false, actorId: existing.actor_id, expiresAt: existing.expires_at };
  }
  if (existing) {
    db.prepare(
      'UPDATE panel_edit_locks SET expires_at = ?, updated_at = ? WHERE scope = ? AND target_id = ?',
    ).run(expiresAt, now.toISOString(), scope, targetId);
  } else {
    db.prepare(
      'INSERT INTO panel_edit_locks (scope, target_id, actor_id, expires_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run(scope, targetId, actorId, expiresAt, now.toISOString());
  }
  return { acquired: true, actorId, expiresAt };
}

function releaseEditLock(db, scope, targetId, actorId) {
  return db.prepare(
    'DELETE FROM panel_edit_locks WHERE scope = ? AND target_id = ? AND actor_id = ?',
  ).run(scope, targetId, actorId).changes > 0;
}

module.exports = {
  acquireEditLock,
  editLockLifetimeMs,
  releaseEditLock,
};
