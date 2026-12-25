'use client';

import { useEffect, useState } from 'react';
import { Download, ExternalLink, Sparkles } from 'lucide-react';
import { getEditionBannerText, getEditionPublicInfo } from '@/lib/edition';

interface EditionState {
  demoMode: boolean;
  demoReadOnly: boolean;
  buyUrl: string | null;
  downloadUrl: string | null;
}

export function DemoBanner() {
  const [info, setInfo] = useState<EditionState>(() => {
    const initial = getEditionPublicInfo();
    return {
      demoMode: initial.demoMode,
      demoReadOnly: initial.demoReadOnly,
      buyUrl: initial.buyUrl,
      downloadUrl: initial.downloadUrl,
    };
  });

  useEffect(() => {
    let active = true;
    fetch('/api/edition', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setInfo({
          demoMode: Boolean(data.demoMode),
          demoReadOnly: Boolean(data.demoReadOnly),
          buyUrl: typeof data.buyUrl === 'string' ? data.buyUrl : null,
          downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : null,
        });
      })
      .catch(() => {
        // Keep build-time fallback
      });
    return () => {
      active = false;
    };
  }, []);

  if (!info.demoMode) return null;

  const customText = process.env.NEXT_PUBLIC_DEMO_BANNER_TEXT?.trim();
  const label = customText
    ? customText
    : info.demoReadOnly
      ? getEditionBannerText()
      : 'Versión Demo interactiva — Entorno de pruebas aislado.';

  return (
    <div className="sticky top-0 left-0 right-0 z-[110] bg-[#0F172A] text-white border-b border-[#F28705]/40 font-montserrat">
      <div className="max-w-7xl mx-auto px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="h-3.5 w-3.5 text-[#F28705] shrink-0" />
          <span className="font-bold tracking-tight truncate">{label}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {info.downloadUrl && (
            <a
              href={info.downloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-full border border-white/20 px-3 py-1 text-[10px] font-black uppercase tracking-wider text-white hover:bg-white/10 transition-colors"
            >
              <Download className="h-3 w-3" />
              Descargar demo
            </a>
          )}
          {info.buyUrl && (
            <a
              href={info.buyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-full bg-[#F28705] px-3 py-1 text-[10px] font-black uppercase tracking-wider text-white hover:bg-[#d17504] transition-colors"
            >
              Adquirir completo
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
