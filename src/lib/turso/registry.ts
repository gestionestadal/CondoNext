import 'server-only';
import { decryptDatabaseToken } from '@/lib/turso/crypto';
import { tursoExecute, type SqlValue } from '@/lib/turso/http';

export const SHARED_REGISTRY_MARKER = 'shared-registry';

export interface TursoRegistryConfig {
  url: string;
  token: string;
  dedicatedRegistry: boolean;
}

/**
 * El registro central puede residir en una base dedicada (TURSO_REGISTRY_*)
 * o en la base principal configurada en Vercel (TURSO_DATABASE_URL / TURSO_AUTH_TOKEN).
 */
export function getTursoRegistryConfig(): TursoRegistryConfig {
  const registryUrl = process.env.TURSO_REGISTRY_DATABASE_URL?.trim() || '';
  const registryToken = process.env.TURSO_REGISTRY_AUTH_TOKEN?.trim() || '';
  if (registryUrl || registryToken) {
    if (!registryUrl || !registryToken) {
      throw new Error('Configura ambas variables TURSO_REGISTRY_DATABASE_URL y TURSO_REGISTRY_AUTH_TOKEN, o elimina ambas para usar la base principal.');
    }
    return { url: registryUrl, token: registryToken, dedicatedRegistry: true };
  }
  const url = process.env.TURSO_DATABASE_URL?.trim() || '';
  const token = process.env.TURSO_AUTH_TOKEN?.trim() || '';
  if (!url || !token) {
    throw new Error('Configura TURSO_DATABASE_URL y TURSO_AUTH_TOKEN para acceder a la base Turso.');
  }
  return { url, token, dedicatedRegistry: false };
}

export interface CondoDatabaseRecord {
  condoId: string;
  displayName: string;
  databaseUrl: string;
  databaseToken: string;
  status: 'provisioning' | 'active' | 'suspended' | 'failed';
  shared?: boolean;
}

let registrySchemaPromise: Promise<void> | null = null;
const tenantSchemaPromises = new Map<string, Promise<void>>();

export async function ensureTursoRegistrySchema(): Promise<void> {
  if (!registrySchemaPromise) {
    registrySchemaPromise = (async () => {
      const { url, token } = getTursoRegistryConfig();
      await tursoExecute(url, token, `
        CREATE TABLE IF NOT EXISTS condo_registry (
          condo_id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          database_url TEXT NOT NULL,
          database_token TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('provisioning','active','suspended','failed')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`);
      await tursoExecute(url, token, `
        CREATE TABLE IF NOT EXISTS auth_users (
          user_id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('super-admin','admin','owner')),
          condo_id TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`);
      await tursoExecute(url, token, `
        CREATE TABLE IF NOT EXISTS auth_login_attempts (
          email TEXT PRIMARY KEY,
          attempts INTEGER NOT NULL DEFAULT 0,
          window_started_at INTEGER NOT NULL,
          locked_until INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`);
      await tursoExecute(url, token, `
        CREATE TABLE IF NOT EXISTS support_audit_events (
          event_id TEXT PRIMARY KEY,
          super_admin_user_id TEXT NOT NULL,
          condo_id TEXT NOT NULL,
          action TEXT NOT NULL,
          collection_name TEXT,
          document_id TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`);
      await tursoExecute(url, token, `
        CREATE TABLE IF NOT EXISTS app_documents (
          collection_name TEXT NOT NULL,
          document_id TEXT NOT NULL,
          document_json TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          version INTEGER NOT NULL DEFAULT 1,
          PRIMARY KEY(collection_name, document_id)
        )`);
      await tursoExecute(url, token, `
        CREATE TABLE IF NOT EXISTS processed_operations (
          idempotency_key TEXT PRIMARY KEY,
          operation_id TEXT NOT NULL,
          outcome_json TEXT NOT NULL,
          processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`);
      await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS saas_plans (plan_id TEXT PRIMARY KEY, name TEXT NOT NULL, duration_months INTEGER NOT NULL CHECK(duration_months IN (1,3,6,12)), price REAL NOT NULL DEFAULT 0 CHECK(price >= 0), currency TEXT NOT NULL DEFAULT 'USD', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
      await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS condo_subscriptions (subscription_id TEXT PRIMARY KEY, condo_id TEXT NOT NULL, plan_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','expired','pending','cancelled')), starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD', notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
      await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS subscription_payments (payment_id TEXT PRIMARY KEY, condo_id TEXT NOT NULL, subscription_id TEXT, amount REAL NOT NULL CHECK(amount > 0), currency TEXT NOT NULL DEFAULT 'USD', method TEXT NOT NULL, reference TEXT, paid_at TEXT NOT NULL, confirmed_by TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
      await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS crm_contacts (contact_id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, phone TEXT, company TEXT, stage TEXT NOT NULL DEFAULT 'lead' CHECK(stage IN ('lead','contacted','proposal','customer','lost')), notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
      await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS support_tickets (ticket_id TEXT PRIMARY KEY, condo_id TEXT, subject TEXT NOT NULL, description TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','urgent')), status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','resolved','closed')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    })().catch(error => {
      registrySchemaPromise = null;
      throw error;
    });
  }
  await registrySchemaPromise;
}

export async function ensureTenantSchema(db: Pick<CondoDatabaseRecord, 'databaseUrl' | 'databaseToken'>): Promise<void> {
  const key = db.databaseUrl.trim();
  let promise = tenantSchemaPromises.get(key);
  if (!promise) {
    promise = (async () => {
      await tursoExecute(db.databaseUrl, db.databaseToken, `
        CREATE TABLE IF NOT EXISTS app_documents (
          collection_name TEXT NOT NULL,
          document_id TEXT NOT NULL,
          document_json TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          version INTEGER NOT NULL DEFAULT 1,
          PRIMARY KEY(collection_name, document_id)
        )`);
      await tursoExecute(db.databaseUrl, db.databaseToken, `
        CREATE TABLE IF NOT EXISTS processed_operations (
          idempotency_key TEXT PRIMARY KEY,
          operation_id TEXT NOT NULL,
          outcome_json TEXT NOT NULL,
          processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`);
    })().catch(error => {
      tenantSchemaPromises.delete(key);
      throw error;
    });
    tenantSchemaPromises.set(key, promise);
  }
  await promise;
}

export async function findCondoDatabase(condoId: string): Promise<CondoDatabaseRecord | null> {
  const id = condoId.trim();
  if (!id || id.length > 128) return null;
  await ensureTursoRegistrySchema();
  const config = getTursoRegistryConfig();
  const result = await tursoExecute(
    config.url,
    config.token,
    'SELECT condo_id, display_name, database_url, database_token, status FROM condo_registry WHERE condo_id = ? LIMIT 1',
    [id]
  );
  const row = result.rows[0];
  if (!row) return null;
  const [storedId, displayName, databaseUrl, databaseToken, status] = row as SqlValue[];
  if (status !== 'active') throw new Error('La base de datos de este condominio no está activa.');
  if (typeof databaseUrl !== 'string' || typeof databaseToken !== 'string') {
    throw new Error('El registro del condominio tiene credenciales inválidas.');
  }
  if (databaseUrl === SHARED_REGISTRY_MARKER && databaseToken === SHARED_REGISTRY_MARKER) {
    // Los tenants heredados viven en la base principal; el registro SaaS puede estar separado.
    const configuredSharedUrl = process.env.TURSO_DATABASE_URL?.trim() || '';
    const configuredSharedToken = process.env.TURSO_AUTH_TOKEN?.trim() || '';
    if (config.dedicatedRegistry && (!configuredSharedUrl || !configuredSharedToken)) {
      throw new Error('El condominio utiliza almacenamiento compartido heredado, pero faltan TURSO_DATABASE_URL y TURSO_AUTH_TOKEN. Se bloqueó el acceso para evitar consultar o modificar la base de registro equivocada.');
    }
    const sharedUrl = configuredSharedUrl || config.url;
    const sharedToken = configuredSharedToken || config.token;
    return {
      condoId: String(storedId),
      displayName: String(displayName),
      databaseUrl: sharedUrl,
      databaseToken: sharedToken,
      status: 'active',
      shared: true,
    };
  }
  return {
    condoId: String(storedId),
    displayName: String(displayName),
    databaseUrl,
    databaseToken: decryptDatabaseToken(databaseToken),
    status: 'active',
    shared: false,
  };
}
