import 'server-only';
import { randomUUID } from 'node:crypto';
import { getTursoRegistryConfig } from '@/lib/turso/registry';
import { tursoExecute } from '@/lib/turso/http';

const LEASE_TTL_MINUTES = 10;
let schemaPromise: Promise<void> | null = null;

async function ensureLeaseSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const { url, token } = getTursoRegistryConfig();
      await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS condo_write_leases (
        lease_id TEXT PRIMARY KEY,
        condo_id TEXT NOT NULL,
        expires_at TEXT NOT NULL
      )`);
      await tursoExecute(url, token, 'CREATE INDEX IF NOT EXISTS idx_condo_write_leases_condo_expiry ON condo_write_leases(condo_id,expires_at)');
      await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS condo_lifecycle_locks (
        condo_id TEXT PRIMARY KEY,
        lock_token TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
}

/**
 * Durable cross-instance writer lease. The INSERT...SELECT is serialized by
 * SQLite with lifecycle-lock acquisition, so a writer cannot enter after freeze.
 * Leases expire after the maximum expected serverless request window and are
 * also released in finally blocks by callers.
 */
export async function acquireCondoWriteLease(condoId: string): Promise<() => Promise<void>> {
  await ensureLeaseSchema();
  const { url, token } = getTursoRegistryConfig();
  await tursoExecute(url, token, "DELETE FROM condo_write_leases WHERE condo_id=? AND expires_at<=CURRENT_TIMESTAMP", [condoId]);
  const leaseId = randomUUID();
  const inserted = await tursoExecute(
    url,
    token,
    `INSERT INTO condo_write_leases(lease_id,condo_id,expires_at)
     SELECT ?,?,datetime('now','+${LEASE_TTL_MINUTES} minutes')
     WHERE EXISTS(SELECT 1 FROM condo_registry WHERE condo_id=? AND status='active')
       AND NOT EXISTS(SELECT 1 FROM condo_lifecycle_locks WHERE condo_id=? AND expires_at>CURRENT_TIMESTAMP)`,
    [leaseId, condoId, condoId, condoId]
  );
  if (inserted.rowsAffected !== 1) throw new Error('CONDO_LIFECYCLE_LOCKED');
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await tursoExecute(url, token, 'DELETE FROM condo_write_leases WHERE lease_id=? AND condo_id=?', [leaseId, condoId]);
  };
}

/**
 * Lifecycle lock first freezes new writers, then waits up to 20 seconds for
 * existing leases to drain. Keep it until migration/deletion has completed or
 * rollback has restored the original tenant state; callers release it in finally.
 */
export async function acquireCondoLifecycleLock(condoId: string): Promise<() => Promise<void>> {
  await ensureLeaseSchema();
  const { url, token } = getTursoRegistryConfig();
  await tursoExecute(url, token, "DELETE FROM condo_write_leases WHERE condo_id=? AND expires_at<=CURRENT_TIMESTAMP", [condoId]);
  await tursoExecute(url, token, "DELETE FROM condo_lifecycle_locks WHERE condo_id=? AND expires_at<=CURRENT_TIMESTAMP", [condoId]);
  const lockToken = randomUUID();

  // First reserve the lifecycle lock without waiting for current writers. The
  // insert and writer-lease insert are serialized by SQLite: once this row is
  // present, all new writers are rejected while existing leases drain.
  const inserted = await tursoExecute(
    url,
    token,
    `INSERT INTO condo_lifecycle_locks(condo_id,lock_token,expires_at)
     SELECT ?,?,datetime('now','+${LEASE_TTL_MINUTES} minutes')
     WHERE EXISTS(SELECT 1 FROM condo_registry WHERE condo_id=? AND status IN ('active','suspended'))
       AND NOT EXISTS(SELECT 1 FROM condo_lifecycle_locks WHERE condo_id=? AND expires_at>CURRENT_TIMESTAMP)`,
    [condoId, lockToken, condoId, condoId]
  );
  if (inserted.rowsAffected !== 1) throw new Error('CONDO_WRITERS_BUSY_OR_LIFECYCLE_LOCKED');

  const release = async () => {
    await tursoExecute(url, token, 'DELETE FROM condo_lifecycle_locks WHERE condo_id=? AND lock_token=?', [condoId, lockToken]);
  };
  try {
    const drainDeadline = Date.now() + 20_000;
    while (Date.now() < drainDeadline) {
      await tursoExecute(url, token, "DELETE FROM condo_write_leases WHERE condo_id=? AND expires_at<=CURRENT_TIMESTAMP", [condoId]);
      const active = await tursoExecute(
        url,
        token,
        'SELECT COUNT(*) FROM condo_write_leases WHERE condo_id=? AND expires_at>CURRENT_TIMESTAMP',
        [condoId]
      );
      if (Number(active.rows[0]?.[0] || 0) === 0) {
        let released = false;
        return async () => {
          if (released) return;
          released = true;
          await release();
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
    throw new Error('CONDO_WRITERS_BUSY_OR_LIFECYCLE_LOCKED');
  } catch (error) {
    await release().catch(() => undefined);
    throw error;
  }
}
