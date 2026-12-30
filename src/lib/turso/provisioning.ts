import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { encryptDatabaseToken } from '@/lib/turso/crypto';
import { tursoExecute, tursoBatch } from '@/lib/turso/http';
import { ensureTenantSchema, ensureTursoRegistrySchema, getTursoRegistryConfig } from '@/lib/turso/registry';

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
  if (!['active', 'suspended'].includes(input.restoreStatus)) throw new Error('Estado original del condominio inválido.');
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


/**
 * Migra exclusivamente los documentos de un tenant heredado desde la base
 * compartida hacia una base Turso nueva. El registro solo cambia después
 * de copiar y verificar todos los documentos.
 */
export async function migrateLegacyCondoDatabase(input: { condoId: string; displayName: string; restoreStatus: 'active' | 'suspended'; superAdminUserId: string }): Promise<{ databaseName: string; documents: number }> {
  const condoId = input.condoId.trim();
  const displayName = input.displayName.trim();
  if (!['active', 'suspended'].includes(input.restoreStatus)) throw new Error('Estado original del condominio inválido.');
  if (!condoId || condoId.length > 128) throw new Error('Identificador de condominio inválido.');
  if (!displayName || displayName.length > 120) throw new Error('Nombre de condominio inválido.');

  await ensureTursoRegistrySchema();
  const registry = getTursoRegistryConfig();
  const legacy = await tursoExecute(registry.url, registry.token,
    'SELECT database_url,database_token FROM condo_registry WHERE condo_id=? LIMIT 1', [condoId]);
  if (!legacy.rows.length || legacy.rows[0][0] !== 'shared-registry' || legacy.rows[0][1] !== 'shared-registry') {
    throw new Error('El condominio no utiliza el almacenamiento compartido heredado.');
  }

  const sourceUrl = process.env.TURSO_DATABASE_URL?.trim() || registry.url;
  const sourceToken = process.env.TURSO_AUTH_TOKEN?.trim() || registry.token;
  if (!sourceUrl || !sourceToken) throw new Error('No se pudo resolver la base Turso compartida de origen.');
  await ensureTenantSchema({ databaseUrl: sourceUrl, databaseToken: sourceToken });

  const name = databaseName(condoId, displayName);
  const created = await platformRequest('/databases', {
    method: 'POST',
    body: JSON.stringify({ name, group: requiredEnv('TURSO_GROUP') }),
  }) as PlatformDatabaseResponse;
  const hostname = created.database?.Hostname ?? created.database?.hostname;
  if (!hostname || !/^[a-z0-9.-]+$/i.test(hostname)) {
    await platformRequest('/databases/' + encodeURIComponent(name), { method: 'DELETE' }).catch(() => undefined);
    throw new Error('Turso devolvió un hostname inesperado para la base de destino.');
  }
  const targetUrl = 'libsql://' + hostname;
  try {
    const tokenResult = await platformRequest('/databases/' + encodeURIComponent(name) + '/auth/tokens?authorization=full-access', {
      method: 'POST',
    }) as PlatformDatabaseResponse;
    if (!tokenResult.jwt) throw new Error('Turso no devolvió el token de la base de destino.');
    const targetToken = tokenResult.jwt;

    await tursoExecute(targetUrl, targetToken, [
      'CREATE TABLE IF NOT EXISTS app_documents (',
      'collection_name TEXT NOT NULL, document_id TEXT NOT NULL, document_json TEXT NOT NULL,',
      'created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
      'version INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(collection_name, document_id))'
    ].join(' '));
    await tursoExecute(targetUrl, targetToken, [
      'CREATE TABLE IF NOT EXISTS processed_operations (',
      'idempotency_key TEXT PRIMARY KEY, operation_id TEXT NOT NULL, outcome_json TEXT NOT NULL,',
      'processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    ].join(' '));

    // Se bloquean nuevas solicitudes antes de entrar aquí y se deja finalizar
    // cualquier escritura que ya estuviera en curso.
    await new Promise(resolve => setTimeout(resolve, 1500));
    const scope = 'condominios/' + condoId + '/%';
    const digest = (rows: unknown[][]) => {
      const hash = createHash('sha256');
      for (const row of rows) hash.update(JSON.stringify(row) + String.fromCharCode(10));
      return hash.digest('hex');
    };

    const sourceRows: unknown[][] = [];
    let offset = 0;
    while (true) {
      const page = await tursoExecute(sourceUrl, sourceToken,
        "SELECT collection_name,document_id,document_json,created_at,updated_at,version FROM app_documents WHERE (collection_name='condominios' AND document_id=?) OR collection_name LIKE ? ORDER BY collection_name,document_id LIMIT 100 OFFSET ?",
        [condoId, scope, offset]);
      sourceRows.push(...page.rows);
      if (page.rows.length < 100) break;
      offset += page.rows.length;
      if (offset > 1000000) throw new Error('La migración supera el límite de seguridad de documentos.');
    }
    if (!sourceRows.length) throw new Error('No se encontraron documentos del condominio en la base compartida; se canceló la migración.');

    // processed_operations no contiene condo_id; se preserva el registro completo
    // para impedir que una operación offline ya aplicada se vuelva a ejecutar.
    const operationRows: unknown[][] = [];
    let operationOffset = 0;
    while (true) {
      const page = await tursoExecute(sourceUrl, sourceToken,
        'SELECT idempotency_key,operation_id,outcome_json,processed_at FROM processed_operations ORDER BY idempotency_key LIMIT 100 OFFSET ?',
        [operationOffset]);
      operationRows.push(...page.rows);
      if (page.rows.length < 100) break;
      operationOffset += page.rows.length;
      if (operationOffset > 1000000) throw new Error('El historial de idempotencia supera el límite de seguridad.');
    }
    for (let start = 0; start < operationRows.length; start += 50) {
      const chunk = operationRows.slice(start, start + 50);
      await tursoBatch(targetUrl, targetToken, chunk.map(row => ({
        sql: 'INSERT INTO processed_operations(idempotency_key,operation_id,outcome_json,processed_at) VALUES(?,?,?,?)',
        args: [String(row[0]), String(row[1]), String(row[2]), String(row[3] ?? '')],
      })));
    }
    const copiedOperations = await tursoExecute(targetUrl, targetToken, 'SELECT COUNT(*) FROM processed_operations');
    if (Number(copiedOperations.rows[0]?.[0] || 0) !== operationRows.length) {
      throw new Error('No se pudo verificar el historial de operaciones offline.');
    }

    for (let start = 0; start < sourceRows.length; start += 50) {
      const chunk = sourceRows.slice(start, start + 50);
      await tursoBatch(targetUrl, targetToken, chunk.map(row => ({
        sql: 'INSERT INTO app_documents(collection_name,document_id,document_json,created_at,updated_at,version) VALUES(?,?,?,?,?,?)',
        args: [String(row[0]), String(row[1]), String(row[2]), String(row[3] ?? ''), String(row[4] ?? ''), Number(row[5] ?? 1)],
      })));
    }

    const readTenantRows = async (databaseUrl: string, databaseToken: string) => {
      const rows: unknown[][] = [];
      let cursor = 0;
      while (true) {
        const page = await tursoExecute(databaseUrl, databaseToken,
          "SELECT collection_name,document_id,document_json,created_at,updated_at,version FROM app_documents WHERE (collection_name='condominios' AND document_id=?) OR collection_name LIKE ? ORDER BY collection_name,document_id LIMIT 100 OFFSET ?",
          [condoId, scope, cursor]);
        rows.push(...page.rows);
        if (page.rows.length < 100) break;
        cursor += page.rows.length;
      }
      return rows;
    };
    const targetRows = await readTenantRows(targetUrl, targetToken);
    if (targetRows.length !== sourceRows.length || digest(targetRows) !== digest(sourceRows)) {
      throw new Error('La verificación de integridad no coincide; el condominio permanece conectado a su base original.');
    }

    // Segunda lectura de origen: si había una escritura en vuelo, se cancela.
    const finalSourceRows = await readTenantRows(sourceUrl, sourceToken);
    if (finalSourceRows.length !== sourceRows.length || digest(finalSourceRows) !== digest(sourceRows)) {
      throw new Error('Se detectaron cambios concurrentes en la base original; se canceló la migración para proteger los datos.');
    }

    const current = await tursoExecute(registry.url, registry.token,
      "SELECT condo_id FROM condo_registry WHERE condo_id=? AND status='provisioning' AND database_url='shared-registry' AND database_token='shared-registry' LIMIT 1",
      [condoId]);
    if (!current.rows.length) throw new Error('El registro cambió durante la migración; no se cambió la conexión del condominio.');

    await tursoBatch(registry.url, registry.token, [
      {
        sql: "UPDATE condo_registry SET database_url=?,database_token=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE condo_id=? AND status='provisioning' AND database_url='shared-registry' AND database_token='shared-registry'",
        args: [targetUrl, encryptDatabaseToken(targetToken), input.restoreStatus, condoId],
      },
      {
        sql: 'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)',
        args: [randomUUID(), input.superAdminUserId, condoId, 'saas.condo.migration.completed', 'condo_registry', condoId],
      },
    ]);

    const verifiedSwitch = await tursoExecute(registry.url, registry.token,
      'SELECT condo_id FROM condo_registry WHERE condo_id=? AND database_url=? LIMIT 1', [condoId, targetUrl]);
    if (!verifiedSwitch.rows.length) throw new Error('No se pudo confirmar el cambio de conexión del condominio.');

    return { databaseName: name, documents: sourceRows.length };
  } catch (error) {
    // Nunca borrar el destino si el registro ya cambió a esa base.
    let safeToDelete = false;
    try {
      const current = await tursoExecute(registry.url, registry.token,
        'SELECT database_url FROM condo_registry WHERE condo_id=? LIMIT 1', [condoId]);
      safeToDelete = !current.rows.length || current.rows[0][0] !== targetUrl;
    } catch {
      // Si no se puede verificar el registro, se conserva la base para evitar dejarlo apuntando a un recurso borrado.
      safeToDelete = false;
    }
    if (safeToDelete) {
      await platformRequest('/databases/' + encodeURIComponent(name), { method: 'DELETE' }).catch(() => undefined);
    }
    throw error;
  }
}
