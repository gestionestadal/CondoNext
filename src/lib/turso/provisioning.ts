import 'server-only';
import { createHash } from 'node:crypto';
import { encryptDatabaseToken } from '@/lib/turso/crypto';
import { tursoExecute } from '@/lib/turso/http';
import { ensureTursoRegistrySchema, getTursoRegistryConfig } from '@/lib/turso/registry';

interface PlatformDatabaseResponse {
  database?: { Hostname?: string; hostname?: string; Name?: string; name?: string };
  jwt?: string;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Falta la variable de servidor ${name}.`);
  return value;
}

async function platformRequest(path: string, init: RequestInit): Promise<any> {
  const token = requiredEnv('TURSO_API_TOKEN');
  const response = await fetch(`https://api.turso.tech/v1/organizations/${encodeURIComponent(requiredEnv('TURSO_ORG'))}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
    cache: 'no-store',
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`;
    throw new Error(`La API de Turso no pudo completar el aprovisionamiento: ${message}`);
  }
  return body;
}

function databaseName(condoId: string, displayName: string): string {
  const slug = displayName.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'condominio';
  const suffix = createHash('sha256').update(condoId).digest('hex').slice(0, 12);
  return `condo-${slug}-${suffix}`.slice(0, 64);
}

/**
 * Crea una base aislada y registra sus credenciales cifradas.
 * Esta función es SOLO servidor y debe invocarse desde un flujo que ya verificó
 * identidad y autorización para registrar un condominio. No es una API pública.
 */
export async function provisionCondoDatabase(input: { condoId: string; displayName: string }): Promise<{ condoId: string; databaseName: string }> {
  const condoId = input.condoId.trim();
  const displayName = input.displayName.trim();
  if (!condoId || condoId.length > 128) throw new Error('Identificador de condominio inválido.');
  if (!displayName || displayName.length > 120) throw new Error('Nombre de condominio inválido.');

  await ensureTursoRegistrySchema();
  const registry = getTursoRegistryConfig();
  const registryUrl = registry.url;
  const registryToken = registry.token;

  const existing = await tursoExecute(
    registryUrl, registryToken,
    'SELECT status FROM condo_registry WHERE condo_id = ? LIMIT 1',
    [condoId]
  );
  if (existing.rows.length) throw new Error('Este condominio ya tiene un registro de base de datos; no se creará otra base automáticamente.');

  const name = databaseName(condoId, displayName);
  const created = await platformRequest('/databases', {
    method: 'POST',
    body: JSON.stringify({ name, group: requiredEnv('TURSO_GROUP') }),
  }) as PlatformDatabaseResponse;
  const hostname = created.database?.Hostname ?? created.database?.hostname;
  if (!hostname || !/^[a-z0-9.-]+$/i.test(hostname)) {
    await platformRequest(`/databases/${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => undefined);
    throw new Error('Turso devolvió un hostname inesperado; se intentó limpiar la base recién creada.');
  }
  const databaseUrl = `libsql://${hostname}`;

  let tokenResult: PlatformDatabaseResponse;
  try {
    tokenResult = await platformRequest(`/databases/${encodeURIComponent(name)}/auth/tokens?authorization=full-access`, {
      method: 'POST',
    }) as PlatformDatabaseResponse;
    if (!tokenResult.jwt) throw new Error('Turso no devolvió el token de acceso.');
  } catch (error) {
    await platformRequest(`/databases/${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => undefined);
    throw error;
  }

  try {
    await tursoExecute(
      registryUrl, registryToken,
      `INSERT INTO condo_registry (condo_id, display_name, database_url, database_token, status)
       VALUES (?, ?, ?, ?, 'provisioning')`,
      [condoId, displayName, databaseUrl, encryptDatabaseToken(tokenResult.jwt!)]
    );
  } catch (error) {
    await platformRequest(`/databases/${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => undefined);
    throw error;
  }

  try {
    await tursoExecute(databaseUrl, tokenResult.jwt, `
      CREATE TABLE IF NOT EXISTS app_documents (
        collection_name TEXT NOT NULL,
        document_id TEXT NOT NULL,
        document_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        version INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (collection_name, document_id)
      )
    `);
    await tursoExecute(databaseUrl, tokenResult.jwt, `
      CREATE TABLE IF NOT EXISTS processed_operations (
        idempotency_key TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        outcome_json TEXT NOT NULL,
        processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await tursoExecute(
      registryUrl, registryToken,
      "UPDATE condo_registry SET status = 'active', updated_at = CURRENT_TIMESTAMP WHERE condo_id = ?",
      [condoId]
    );
  } catch (error) {
    await tursoExecute(
      registryUrl, registryToken,
      "UPDATE condo_registry SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE condo_id = ?",
      [condoId]
    ).catch(() => undefined);
    throw error;
  }

  return { condoId, databaseName: name };
}

/** Indica si están presentes todas las variables necesarias para aprovisionar bases aisladas por condominio. */
export function isProvisioningConfigured(): boolean {
  const keys = [
    'TURSO_API_TOKEN',
    'TURSO_ORG',
    'TURSO_GROUP',
    'TURSO_CREDENTIALS_ENCRYPTION_KEY',
  ];
  return keys.every(name => Boolean(process.env[name]?.trim()));
}


/**
 * Elimina exclusivamente una base dedicada creada para un condominio.
 * No acepta marcadores de bases compartidas ni hostnames externos a Turso.
 * Es idempotente: un 404 significa que la base ya no existe.
 */
export async function deleteCondoDatabase(databaseUrl: string, condoId: string): Promise<void> {
  const value = databaseUrl.trim();
  if (!value || value.startsWith('shared-') || !/^libsql:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.turso\.io$/i.test(value)) {
    throw new Error('La base del condominio no es una base Turso independiente; se protege contra eliminación compartida.');
  }
  const hostname = value.replace(/^libsql:\/\//i, '');
  const match = hostname.match(/^(condo-.+-[a-f0-9]{12})(?:-[a-z0-9-]+)?\.turso\.io$/i);
  const name = match?.[1] || '';
  const expectedSuffix = createHash('sha256').update(condoId).digest('hex').slice(0, 12);
  if (!/^condo-[a-z0-9-]{8,64}$/i.test(name) || !name.endsWith('-' + expectedSuffix)) {
    throw new Error('La base no coincide con el identificador del condominio; se canceló la eliminación.');
  }
  const token = requiredEnv('TURSO_API_TOKEN');
  const org = requiredEnv('TURSO_ORG');
  const response = await fetch(`https://api.turso.tech/v1/organizations/${encodeURIComponent(org)}/databases/${encodeURIComponent(name)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    cache: 'no-store',
  });
  if (response.status === 404) return;
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const message = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`;
    throw new Error(`Turso no pudo eliminar la base del condominio: ${message}`);
  }
}
