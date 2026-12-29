import { NextResponse } from 'next/server';
import { getTursoRegistryConfig } from '@/lib/turso/registry';
import { isProvisioningConfigured } from '@/lib/turso/provisioning';
import { tursoExecute } from '@/lib/turso/http';
import { getServerEditionMetadata } from '@/lib/edition-guard';
import { requireAdminSession } from '@/lib/turso/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Detailed diagnostics are restricted to the Super Admin and perform read-only queries.
export async function GET() {
  try {
    const session = await requireAdminSession();
    if (session.role !== 'super-admin') {
      return NextResponse.json({ error: 'Solo el superadministrador.' }, { status: 403 });
    }

    const hasDedicatedRegistry = Boolean(
      process.env.TURSO_REGISTRY_DATABASE_URL?.trim() &&
      process.env.TURSO_REGISTRY_AUTH_TOKEN?.trim()
    );
    const hasPrimaryDb = Boolean(
      process.env.TURSO_DATABASE_URL?.trim() &&
      process.env.TURSO_AUTH_TOKEN?.trim()
    );
    const registryMode = hasDedicatedRegistry ? 'dedicated' : hasPrimaryDb ? 'single' : 'missing';
    const sessionSecretConfigured = Boolean(
      process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32
    );
    const encryptionKeyConfigured = Boolean(
      process.env.TURSO_CREDENTIALS_ENCRYPTION_KEY?.trim()
    );
    const provisioningConfigured = isProvisioningConfigured();
    const bootstrapConfigured = Boolean(
      process.env.EFAS_BOOTSTRAP_ADMIN_EMAIL?.trim() &&
      process.env.EFAS_BOOTSTRAP_ADMIN_PASSWORD &&
      process.env.EFAS_BOOTSTRAP_TOKEN &&
      process.env.EFAS_BOOTSTRAP_TOKEN.length >= 32
    );

    let tursoReachable = false;
    let schemaReady = false;
    let userCount: number | null = null;
    let condoCount: number | null = null;
    let errorCode: string | null = null;

    if (registryMode !== 'missing') {
      try {
        const { url, token } = getTursoRegistryConfig();
        const [usersRes, condosRes] = await Promise.all([
          tursoExecute(url, token, 'SELECT COUNT(*) FROM auth_users'),
          tursoExecute(url, token, 'SELECT COUNT(*) FROM condo_registry'),
        ]);
        tursoReachable = true;
        schemaReady = true;
        userCount = Number(usersRes.rows[0]?.[0] ?? 0);
        condoCount = Number(condosRes.rows[0]?.[0] ?? 0);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'UNKNOWN';
        const httpMatch = message.match(/HTTP\\s+(\\d{3})/);
        errorCode = httpMatch ? `TURSO_HTTP_${httpMatch[1]}` : 'TURSO_CONNECTION_ERROR';
      }
    }

    const ok = tursoReachable && schemaReady && sessionSecretConfigured;
    const saasReady = ok && hasDedicatedRegistry && encryptionKeyConfigured && provisioningConfigured;
    const saasWarnings: string[] = [];
    if (!hasDedicatedRegistry) saasWarnings.push('El registro SaaS comparte la base principal; configura TURSO_REGISTRY_* para aislar el registro central.');
    if (!encryptionKeyConfigured) saasWarnings.push('Falta TURSO_CREDENTIALS_ENCRYPTION_KEY; no se puede almacenar de forma segura el token de cada base tenant.');
    if (!provisioningConfigured) saasWarnings.push('El aprovisionamiento automático de bases por condominio no está configurado.');

    const editionInfo = getServerEditionMetadata();
    return NextResponse.json(
      {
        ok,
        saasReady,
        saasWarnings,
        tenantProvisioningMode: provisioningConfigured
          ? 'automatic-database-per-condominium'
          : 'shared-database-fallback',
        edition: editionInfo.edition,
        demoMode: editionInfo.demoMode,
        demoReadOnly: editionInfo.demoReadOnly,
        demoAccessEnabled: editionInfo.demoAccessEnabled,
        crmBuyUrl: editionInfo.buyUrl,
        crmDownloadUrl: editionInfo.downloadUrl,
        registryMode,
        tursoConfigured: registryMode !== 'missing',
        tursoReachable,
        schemaReady,
        userCount,
        condoCount,
        sessionSecretConfigured,
        encryptionKeyConfigured,
        provisioningConfigured,
        bootstrapConfigured,
        error: errorCode,
      },
      { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : 500;
    return NextResponse.json(
      { error: status === 401 ? 'Debes iniciar sesión.' : 'No se pudo consultar el diagnóstico.' },
      { status, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
