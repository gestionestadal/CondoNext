'use client';

import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { Toaster } from '@/components/ui/toaster';
import { ThemeProvider } from '@/components/theme-provider';
import { AuthProvider, useAuth } from '@/hooks/use-auth';
import { AuthorizationProvider } from '@/hooks/use-authorization';
import { SupportBanner } from '@/components/support-banner';
import { DemoBanner } from '@/components/demo-banner';
import { Loader2 } from 'lucide-react';
import { OfflineSyncBridge } from '@/components/offline-sync-bridge';
import { ServiceWorkerRegister } from '@/components/service-worker-register';
import { COMPANY_NAME, SYSTEM_LOGO } from '@/lib/constants';

const publicPaths = ['/', '/welcome', '/login', '/forgot-password', '/register', '/onboarding', '/planes'];

function AuthGuard({ children }: { children: ReactNode }) {
  const { user, loading, activeCondoId, role } = useAuth();
  const pathname = usePathname() ?? '';
  const router = useRouter();

  useEffect(() => {
    if (loading) return;

    const isPublic = publicPaths.some((path) => pathname === path);

    if (!user && !isPublic) {
      router.replace('/welcome');
    }

    if (user && isPublic && pathname !== '/planes') {
      if (role === 'super-admin') {
        router.replace('/super-admin');
      } else if (activeCondoId) {
        router.replace(`/${activeCondoId}/${role === 'owner' ? 'owner' : 'admin'}/dashboard`);
      } else {
        router.replace('/welcome');
      }
    }
  }, [user, loading, pathname, router, activeCondoId, role]);

  if (loading) {
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center bg-[#1A1D23] fixed inset-0 z-[500] px-6">
        <div className="flex flex-col items-center gap-5">
          <div className="rounded-2xl bg-white px-5 py-3 shadow-2xl">
            <img
              src={SYSTEM_LOGO}
              alt={COMPANY_NAME}
              className="h-12 w-auto object-contain"
            />
          </div>
          <Loader2 className="h-8 w-8 animate-spin text-[#0070E0]" />
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <ServiceWorkerRegister />
      <OfflineSyncBridge />
      <ThemeProvider
        attribute="class"
        defaultTheme="dark"
        enableSystem={false}
        disableTransitionOnChange
      >
        <AuthorizationProvider>
          <AuthGuard>
            <div className="relative flex min-h-screen w-full flex-col">
              <DemoBanner />
              <SupportBanner />
              {children}
            </div>
          </AuthGuard>
          <Toaster />
        </AuthorizationProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}
