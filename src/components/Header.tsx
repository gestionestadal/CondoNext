'use client';

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/use-auth';
import { db, auth } from '@/lib/turso/connection';
import { doc, subscribe, getDoc } from '@/lib/turso/document-store';
import { signOutSession } from '@/lib/turso/session-client';
import { Loader2, Power } from 'lucide-react';
import { SYSTEM_LOGO } from '@/lib/constants';

function safeLogoSrc(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  if (/^data:image\/(png|jpe?g|webp|gif|avif);base64,[a-zA-Z0-9+/=]+$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed;
  } catch {
    return null;
  }
  return null;
}

export default function Header() {
  const params = useParams();
  const router = useRouter();
  const { role, activeCondoId, companyInfo: authCompanyInfo, loading: authLoading } = useAuth();

  const [tasaBCV, setTasaBCV] = useState<number | string>('---');
  const [supportInfo, setSupportInfo] = useState<any>(null);
  const [settingsCompanyInfo, setSettingsCompanyInfo] = useState<any>(null);
  const [storedSupportId, setStoredSupportId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setStoredSupportId(localStorage.getItem('support_condo_id') || localStorage.getItem('support_mode_id'));
  }, []);

  const urlCondoId = params?.condoId as string | undefined;
  const isSuperAdmin = role === 'super-admin';

  const workingCondoId = urlCondoId || (isSuperAdmin ? storedSupportId : activeCondoId);
  const isSupportMode = !!(isSuperAdmin && (storedSupportId || urlCondoId));

  useEffect(() => {
    setSupportInfo(null);
    setSettingsCompanyInfo(null);
    setTasaBCV('---');
    if (!workingCondoId || workingCondoId === '[condoId]') return;

    let active = true;
    getDoc(doc(db, 'condominios', workingCondoId))
      .then((docSnap) => {
        if (active && docSnap.exists()) setSupportInfo(docSnap.data());
      })
      .catch(() => undefined);

    const settingsRef = doc(db, 'condominios', workingCondoId, 'config', 'mainSettings');
    const unsubscribe = subscribe(
      settingsRef,
      (docSnap) => {
        if (!active || !docSnap.exists()) return;
        const data = docSnap.data();
        if (data?.companyInfo && typeof data.companyInfo === 'object') {
          setSettingsCompanyInfo(data.companyInfo);
        }
        if (Array.isArray(data.exchangeRates)) {
          const rateActive = data.exchangeRates.find((r: any) => r.active === true);
          if (rateActive) {
            const valor = rateActive.rate || rateActive.value || rateActive.monto;
            setTasaBCV(
              typeof valor === 'number'
                ? valor.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                : valor
            );
          }
        }
      },
      (error) => {
        console.warn('Header: Error en listener de configuración:', error.message);
      }
    );
    const formatRate = (valor: unknown) => {
      if (typeof valor === 'number' && Number.isFinite(valor)) {
        return valor.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
      return typeof valor === 'string' && valor.trim() ? valor : '---';
    };

    const syncBcv = async () => {
      if (!active || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      try {
        const res = await fetch(`/api/bcv/sync?condoId=${encodeURIComponent(workingCondoId)}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (!res.ok) return;
        const payload = await res.json().catch(() => null);
        if (active && payload?.ok && typeof payload.activeRate === 'number') {
          setTasaBCV(formatRate(payload.activeRate));
        }
      } catch {
        // Silencioso: conserva la última tasa cargada desde Turso.
      }
    };

    void syncBcv();
    const intervalId = window.setInterval(() => void syncBcv(), 5 * 60 * 1000);
    const onFocus = () => void syncBcv();
    const onOnline = () => void syncBcv();
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);

    return () => {
      active = false;
      unsubscribe();
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    };
  }, [workingCondoId]);

  const info = {
    ...(authCompanyInfo || {}),
    ...(supportInfo || {}),
    ...(settingsCompanyInfo || {}),
  };
  const condoLogo =
    safeLogoSrc(settingsCompanyInfo?.logo) ||
    safeLogoSrc(supportInfo?.logo) ||
    safeLogoSrc(authCompanyInfo?.logo);

  const handleExit = async () => {
    if (isSupportMode && isSuperAdmin) {
      localStorage.removeItem('support_condo_id');
      localStorage.removeItem('support_mode_id');
      router.push('/super-admin');
    } else {
      try {
        await signOutSession(auth);
        localStorage.removeItem('activeCondoId');
        localStorage.removeItem('workingCondoId');
        localStorage.removeItem('userRole');
        localStorage.removeItem('support_condo_id');
        localStorage.removeItem('support_mode_id');
        router.push('/');
      } catch (error) {
        console.error('Error al cerrar sesión:', error);
      }
    }
  };

  return (
    <header className="sticky top-4 z-40 mx-4 flex h-16 md:h-20 items-center justify-between gap-4 rounded-2xl border bg-[#1A1D23]/90 px-4 md:px-6 shadow-xl backdrop-blur-md text-white">
      <div className="flex items-center gap-4 overflow-hidden">
        <div className="relative flex h-10 w-10 md:h-14 md:w-14 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-white/20 bg-white shadow-lg">
          {condoLogo ? (
            <img src={condoLogo} alt={info?.name || info?.nombre || 'Logo del condominio'} className="h-full w-full object-cover" />
          ) : (
            <img src="/icon-emblem.png" alt="CondoNEXO" className="h-full w-full object-contain p-1" />
          )}
        </div>

        <div className="flex flex-col min-w-0">
          <h1 className="text-base md:text-xl font-black uppercase tracking-tighter text-[#4A90E2] leading-tight truncate">
            {authLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : info?.name || info?.nombre || 'Cargando...'}
          </h1>
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400 opacity-80 truncate">
            {info?.rif ? `RIF: ${info.rif}` : `ID: ${workingCondoId || ''}`}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 md:gap-8">
        <div className="hidden md:flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white overflow-hidden shadow-md border border-white/10">
            <img src="/logo-bcv.png" alt="BCV" className="h-full w-full object-cover" />
          </div>
          <div className="flex flex-col leading-none">
            <span className="text-[10px] font-black uppercase text-[#4CAF50] tracking-widest mb-0.5">Tasa Oficial BCV</span>
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-black tabular-nums tracking-tighter">{tasaBCV}</span>
              <span className="text-xs font-bold text-slate-400 uppercase">VES</span>
            </div>
          </div>
        </div>

        <button
          onClick={handleExit}
          title={isSupportMode ? 'Finalizar Soporte' : 'Cerrar Sesión'}
          className="flex h-10 w-10 md:h-12 md:w-12 items-center justify-center rounded-full border-2 border-red-500 bg-red-500/10 text-red-500 hover:bg-red-500 hover:text-white transition-all duration-300 shadow-lg shadow-red-500/20 active:scale-90"
        >
          <Power className="h-5 w-5 md:h-6 md:w-6 stroke-[3px]" />
        </button>
      </div>
    </header>
  );
}
