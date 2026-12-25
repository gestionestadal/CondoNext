'use client';

import { useEffect } from 'react';

/** Registers the same-origin offline shell; API responses are deliberately never cached. */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV !== 'production') {
      void navigator.serviceWorker.getRegistrations()
        .then(registrations => Promise.all(registrations.map(reg => reg.unregister())))
        .catch(() => undefined);
      if ('caches' in window) {
        void caches.keys()
          .then(keys => Promise.all(keys.filter(k => k.startsWith('efas-condosys-')).map(k => caches.delete(k))))
          .catch(() => undefined);
      }
      return;
    }
    let disposed = false;
    void navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then(registration => {
        if (!disposed) void registration.update().catch(() => undefined);
      })
      .catch(error => {
        // PWA support is optional; the application must remain usable without it.
        console.warn('No se pudo activar el modo offline del shell:', error);
      });
    return () => { disposed = true; };
  }, []);

  return null;
}
