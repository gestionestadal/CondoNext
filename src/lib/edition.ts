export type AppEdition = 'full' | 'demo';

function normalizeEdition(raw: string | undefined): AppEdition {
  return raw?.trim().toLowerCase() === 'demo' ? 'demo' : 'full';
}

function parseOptionalBool(raw: string | undefined, fallback: boolean): boolean {
  const value = raw?.trim().toLowerCase();
  if (value === 'true' || value === '1' || value === 'yes') return true;
  if (value === 'false' || value === '0' || value === 'no') return false;
  return fallback;
}

function safePublicUrl(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves the active edition ('full' | 'demo').
 * Client components read NEXT_PUBLIC_APP_EDITION (inlined at build time by Next.js).
 * Server code also checks APP_EDITION as a fallback.
 */
export function getAppEdition(): AppEdition {
  if (typeof process === 'undefined') return 'full';
  return normalizeEdition(process.env.NEXT_PUBLIC_APP_EDITION ?? process.env.APP_EDITION);
}

export function isDemoEdition(): boolean {
  return getAppEdition() === 'demo';
}

/**
 * In demo edition, write operations are blocked by default (read-only showcase)
 * unless DEMO_READ_ONLY / NEXT_PUBLIC_DEMO_READ_ONLY is explicitly set to 'false'.
 */
export function isDemoReadOnly(): boolean {
  if (!isDemoEdition()) return false;
  const raw =
    process.env.DEMO_READ_ONLY ??
    process.env.NEXT_PUBLIC_DEMO_READ_ONLY;
  return parseOptionalBool(raw, true);
}

export function getCrmBuyUrl(): string | null {
  return safePublicUrl(process.env.NEXT_PUBLIC_CRM_BUY_URL ?? process.env.CRM_BUY_URL);
}

export function getCrmDownloadUrl(): string | null {
  return safePublicUrl(process.env.NEXT_PUBLIC_CRM_DOWNLOAD_URL ?? process.env.CRM_DOWNLOAD_URL);
}

export function getEditionBannerText(): string {
  const custom = process.env.NEXT_PUBLIC_DEMO_BANNER_TEXT?.trim();
  if (custom) return custom;
  return isDemoReadOnly()
    ? 'Versión Demo (solo lectura) — Los cambios no se guardan en esta instancia.'
    : 'Versión Demo interactiva — Entorno de pruebas aislado.';
}

export function getEditionPublicInfo() {
  const edition = getAppEdition();
  return {
    edition,
    demoMode: edition === 'demo',
    demoReadOnly: isDemoReadOnly(),
    buyUrl: getCrmBuyUrl(),
    downloadUrl: getCrmDownloadUrl(),
  };
}
