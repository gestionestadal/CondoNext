import 'server-only';
import { NextResponse } from 'next/server';
import { getAppEdition, getCrmBuyUrl, getCrmDownloadUrl, isDemoEdition, isDemoReadOnly } from '@/lib/edition';

export function blockIfDemoReadOnly(): NextResponse | null {
  if (!isDemoReadOnly()) return null;
  return NextResponse.json(
    {
      error:
        'Esta acción está deshabilitada en la versión Demo (solo lectura). Adquiere la versión completa para guardar cambios.',
      code: 'DEMO_READ_ONLY',
      edition: 'demo',
      buyUrl: getCrmBuyUrl(),
    },
    { status: 403, headers: { 'Cache-Control': 'no-store' } }
  );
}

export function isDemoQuickAccessEnabled(): boolean {
  if (!isDemoEdition()) return false;
  return process.env.DEMO_ACCESS_ENABLED?.trim().toLowerCase() === 'true';
}

export function getDemoAccountEmail(role: 'admin' | 'owner'): string | null {
  const raw =
    role === 'admin'
      ? process.env.DEMO_ADMIN_EMAIL
      : process.env.DEMO_OWNER_EMAIL;
  const email = raw?.trim().toLowerCase() || '';
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function getServerEditionMetadata() {
  const edition = getAppEdition();
  const quickAccessEnabled = isDemoQuickAccessEnabled();
  return {
    edition,
    demoMode: edition === 'demo',
    demoReadOnly: isDemoReadOnly(),
    buyUrl: getCrmBuyUrl(),
    downloadUrl: getCrmDownloadUrl(),
    demoAccessEnabled: quickAccessEnabled,
    demoPortals: {
      admin: quickAccessEnabled && Boolean(getDemoAccountEmail('admin')),
      owner: quickAccessEnabled && Boolean(getDemoAccountEmail('owner')),
    },
  };
}
