import 'server-only';
import { ensureTenantSchema, ensureTursoRegistrySchema, findCondoDatabase, getTursoRegistryConfig } from '@/lib/turso/registry';
import { tursoExecute } from '@/lib/turso/http';
import { acquireCondoWriteLease } from '@/lib/turso/tenant-write-lease';

export const BCV_RATE_URL = 'https://bcv.today/api/v1/rate.json';
export const BCV_HISTORY_URL = 'https://bcv.today/api/v1/history.json';
export const BCV_HISTORY_DAYS = 60;
const ALLOWED_BCV_HOST = 'bcv.today';
const CACHE_TTL_MS = 60 * 1000;
export const AUTO_SYNC_INTERVAL_MS = 15 * 60 * 1000;

export interface ExchangeRateEntry {
  id: string;
  date: string;
  rate: number;
  active: boolean;
  source?: string;
  effectiveDate?: string;
  eur?: number;
  updatedAt?: string;
}

export interface BcvFetchResult {
  latest: ExchangeRateEntry;
  history: ExchangeRateEntry[];
  fetchedAt: string;
}

export interface CondoSyncResult {
  condoId: string;
  updated: boolean;
  totalRates: number;
  activeRate: number | null;
  rateDate: string | null;
  effectiveDate: string | null;
  lastSyncAt: string;
  source: string;
}

let cachedBcvData: { expiresAt: number; data: BcvFetchResult } | null = null;

function isSafeBcvUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname === ALLOWED_BCV_HOST;
  } catch {
    return false;
  }
}

function isValidIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toPositiveRate(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 10000) / 10000;
}

function toEntry(raw: any): ExchangeRateEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const date = isValidIsoDate(raw.date) ? raw.date : isValidIsoDate(raw.effective_date) ? raw.effective_date : null;
  const usd = toPositiveRate(raw.USD);
  if (!date || usd === null) return null;
  const eur = toPositiveRate(raw.EUR);
  const entry: ExchangeRateEntry = {
    id: `bcv-${date}`,
    date,
    rate: usd,
    active: false,
    source: 'bcv.today',
  };
  if (isValidIsoDate(raw.effective_date)) entry.effectiveDate = raw.effective_date;
  if (eur !== null) entry.eur = eur;
  if (typeof raw.updated_at === 'string' && raw.updated_at.length <= 64) entry.updatedAt = raw.updated_at;
  return entry;
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

async function fetchJsonFromBcv(url: string): Promise<any> {
  if (!isSafeBcvUrl(url)) {
    throw new Error('URL de BCV no permitida.');
  }
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': 'EFAS-CondoSys/1.0' },
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    throw new Error(`BCV Today respondió HTTP ${response.status}.`);
  }
  return response.json();
}

/**
 * Obtiene la tasa oficial vigente y los últimos 60 días calendario desde BCV Today API v1.
 * Usa caché en memoria de 60 segundos para evitar exceso de peticiones en tiempo real.
 */
export async function fetchBcvRatesLast60Days(force = false): Promise<BcvFetchResult> {
  const now = Date.now();
  if (!force && cachedBcvData && cachedBcvData.expiresAt > now) {
    return cachedBcvData.data;
  }

  const [latestRaw, historyRaw] = await Promise.all([
    fetchJsonFromBcv(BCV_RATE_URL),
    fetchJsonFromBcv(BCV_HISTORY_URL),
  ]);

  const latest = toEntry(latestRaw);
  if (!latest) {
    throw new Error('Formato inesperado en la tasa vigente de BCV Today.');
  }
  if (!Array.isArray(historyRaw)) {
    throw new Error('Formato inesperado en el historial de BCV Today.');
  }

  const byDate = new Map<string, ExchangeRateEntry>();
  const cutoffDate = shiftIsoDate(latest.date, -(BCV_HISTORY_DAYS - 1));

  // Tomar una ventana reciente antes de filtrar por los últimos 60 días calendario
  const recentSlice = historyRaw.slice(-Math.max(BCV_HISTORY_DAYS + 15, 90));
  for (const row of recentSlice) {
    const entry = toEntry(row);
    if (!entry) continue;
    if (entry.date >= cutoffDate && entry.date <= latest.date) {
      byDate.set(entry.date, entry);
    }
  }

  // Asegurar que la tasa vigente de rate.json siempre sobrescriba su fecha en el historial
  byDate.set(latest.date, latest);

  const history = Array.from(byDate.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, BCV_HISTORY_DAYS)
    .map((entry, idx) => ({ ...entry, active: idx === 0 }));

  const result: BcvFetchResult = {
    latest: history[0] || { ...latest, active: true },
    history,
    fetchedAt: new Date().toISOString(),
  };

  cachedBcvData = { expiresAt: now + CACHE_TTL_MS, data: result };
  return result;
}

/**
 * Fusiona tasas BCV oficiales con el historial existente de un condominio sin duplicados.
 * Conserva tasas manuales marcadas explícitamente con source === 'manual'.
 */
export function mergeExchangeRates(
  existingRaw: unknown,
  incoming: ExchangeRateEntry[]
): { merged: ExchangeRateEntry[]; changed: boolean } {
  const existing: ExchangeRateEntry[] = Array.isArray(existingRaw)
    ? existingRaw.filter((r): r is ExchangeRateEntry => !!r && typeof r === 'object' && isValidIsoDate(r.date) && typeof r.rate === 'number')
    : [];

  const manualByDate = new Map<string, ExchangeRateEntry>();
  const byIdOrDate = new Map<string, ExchangeRateEntry>();

  for (const entry of existing) {
    if (entry.source === 'manual') {
      manualByDate.set(entry.date, entry);
      byIdOrDate.set(`manual-${entry.date}-${entry.id}`, { ...entry });
    } else if (typeof entry.id === 'string' && entry.id.startsWith('bcv-')) {
      byIdOrDate.set(`bcv-${entry.date}`, { ...entry });
    } else {
      // Entradas previas sin etiqueta source se conservan salvo que la misma fecha llegue desde BCV oficial
      byIdOrDate.set(`legacy-${entry.date}-${entry.id}`, { ...entry });
    }
  }

  for (const bcv of incoming) {
    if (manualByDate.has(bcv.date)) continue;
    // Eliminar posibles entradas heredadas de la misma fecha para evitar duplicados con la tasa oficial BCV
    for (const [key, value] of Array.from(byIdOrDate.entries())) {
      if (key.startsWith(`legacy-${bcv.date}-`) && value.date === bcv.date) {
        byIdOrDate.delete(key);
      }
    }
    byIdOrDate.set(`bcv-${bcv.date}`, { ...bcv, id: `bcv-${bcv.date}`, source: 'bcv.today' });
  }

  const merged = Array.from(byIdOrDate.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((entry, idx) => ({ ...entry, active: idx === 0 }));

  const changed = JSON.stringify(existing) !== JSON.stringify(merged);
  return { merged, changed };
}

function countBcvRatesInLast60Days(rates: unknown, referenceDate: string): number {
  if (!Array.isArray(rates)) return 0;
  const cutoff = shiftIsoDate(referenceDate, -(BCV_HISTORY_DAYS - 1));
  const seen = new Set<string>();
  for (const r of rates) {
    if (
      r &&
      typeof r === 'object' &&
      isValidIsoDate((r as any).date) &&
      typeof (r as any).rate === 'number' &&
      (r as any).date >= cutoff &&
      (r as any).date <= referenceDate
    ) {
      seen.add((r as any).date);
    }
  }
  return seen.size;
}

export async function syncCondoExchangeRates(
  condoId: string,
  options?: { force?: boolean; bcvData?: BcvFetchResult }
): Promise<CondoSyncResult> {
  const db = await findCondoDatabase(condoId);
  if (!db) {
    throw new Error('CONDO_NOT_FOUND');
  }
  const releaseLease = await acquireCondoWriteLease(condoId);
  try {
  await ensureTenantSchema(db);

  const settingsRes = await tursoExecute(
    db.databaseUrl,
    db.databaseToken,
    'SELECT document_json,version FROM app_documents WHERE collection_name=? AND document_id=? LIMIT 1',
    [`condominios/${condoId}/config`, 'mainSettings']
  );

  let settings: Record<string, any> = {};
  if (settingsRes.rows.length) {
    try {
      const parsed = JSON.parse(String(settingsRes.rows[0][0]));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        settings = parsed;
      }
    } catch {
      settings = {};
    }
  }

  const lastSyncMs = typeof settings.bcvLastSyncAt === 'string' ? Date.parse(settings.bcvLastSyncAt) : 0;
  const existingRates = Array.isArray(settings.exchangeRates) ? settings.exchangeRates : [];
  const existingActive = existingRates.find((r: any) => r?.active === true) || existingRates[0] || null;
  const isFresh =
    !options?.force &&
    Number.isFinite(lastSyncMs) &&
    lastSyncMs > 0 &&
    Date.now() - lastSyncMs < AUTO_SYNC_INTERVAL_MS;

  // Si está recién sincronizado y ya tiene los 60 días completos, responder rápido sin reescribir Turso
  if (isFresh && existingActive && isValidIsoDate(existingActive.date)) {
    const coverage = countBcvRatesInLast60Days(existingRates, existingActive.date);
    if (coverage >= BCV_HISTORY_DAYS - 1) {
      return {
        condoId,
        updated: false,
        totalRates: existingRates.length,
        activeRate: typeof existingActive.rate === 'number' ? existingActive.rate : null,
        rateDate: existingActive.date,
        effectiveDate: existingActive.effectiveDate || existingActive.date,
        lastSyncAt: settings.bcvLastSyncAt,
        source: BCV_RATE_URL,
      };
    }
  }

  const bcvData = options?.bcvData || (await fetchBcvRatesLast60Days(!!options?.force));
  const { merged, changed } = mergeExchangeRates(settings.exchangeRates, bcvData.history);
  const nowIso = new Date().toISOString();
  const active = merged[0] || bcvData.latest;

  const shouldWrite = changed || !settingsRes.rows.length || options?.force || !isFresh;
  if (shouldWrite) {
    const updatedSettings = {
      ...settings,
      exchangeRates: merged,
      bcvLastSyncAt: nowIso,
      bcvSource: BCV_RATE_URL,
      lastUpdated: nowIso,
    };
    // Revalidar el registro antes de escribir para no enviar tasas a una base
    // que ya haya sido sustituida por una migración del condominio.
    const currentDb = await findCondoDatabase(condoId);
    if (!currentDb || currentDb.databaseUrl !== db.databaseUrl) {
      throw new Error('CONDO_DATABASE_CHANGED');
    }

    const collectionName = `condominios/${condoId}/config`;
    const serializedSettings = JSON.stringify(updatedSettings);
    if (settingsRes.rows.length) {
      const expectedVersion = Number(settingsRes.rows[0][1] || 1);
      const write = await tursoExecute(
        db.databaseUrl,
        db.databaseToken,
        'UPDATE app_documents SET document_json=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE collection_name=? AND document_id=? AND version=?',
        [serializedSettings, collectionName, 'mainSettings', expectedVersion]
      );
      if (!write.rowsAffected) {
        throw new Error('BCV_SETTINGS_CONFLICT');
      }
    } else {
      // No usar UPSERT: si otro proceso creó la configuración en paralelo,
      // la restricción única debe producir un conflicto en vez de sobrescribirla.
      await tursoExecute(
        db.databaseUrl,
        db.databaseToken,
        'INSERT INTO app_documents(collection_name,document_id,document_json,version) VALUES(?,?,?,1)',
        [collectionName, 'mainSettings', serializedSettings]
      );
    }
  }

  return {
    condoId,
    updated: changed || !settingsRes.rows.length,
    totalRates: merged.length,
    activeRate: active?.rate ?? null,
    rateDate: active?.date ?? null,
    effectiveDate: active?.effectiveDate ?? active?.date ?? null,
    lastSyncAt: nowIso,
    source: BCV_RATE_URL,
  };
  } finally {
    await releaseLease().catch(() => undefined);
  }
}

export async function syncAllCondosExchangeRates(force = true): Promise<{
  fetchedAt: string;
  activeRate: number;
  rateDate: string;
  totalHistoryDays: number;
  synced: number;
  results: Array<CondoSyncResult | { condoId: string; error: string }>;
}> {
  await ensureTursoRegistrySchema();
  const { url, token } = getTursoRegistryConfig();
  const condosRes = await tursoExecute(
    url,
    token,
    "SELECT condo_id FROM condo_registry WHERE status = 'active' ORDER BY created_at DESC"
  );
  const bcvData = await fetchBcvRatesLast60Days(force);
  const results: Array<CondoSyncResult | { condoId: string; error: string }> = [];

  for (const row of condosRes.rows) {
    const condoId = String(row[0]);
    try {
      const res = await syncCondoExchangeRates(condoId, { force, bcvData });
      results.push(res);
    } catch (error) {
      results.push({
        condoId,
        error: error instanceof Error ? error.message : 'Error sincronizando condominio.',
      });
    }
  }

  return {
    fetchedAt: bcvData.fetchedAt,
    activeRate: bcvData.latest.rate,
    rateDate: bcvData.latest.date,
    totalHistoryDays: bcvData.history.length,
    synced: results.filter((r) => !('error' in r)).length,
    results,
  };
}
