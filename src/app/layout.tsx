import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { Montserrat } from 'next/font/google';
import './globals.css';
import { cn } from '@/lib/utils';
import { AppShell } from '@/components/app-shell';
import {
  COMPANY_DESCRIPTION,
  COMPANY_NAME,
  COMPANY_TAGLINE,
  SYSTEM_OG_IMAGE,
} from '@/lib/constants';

const montserrat = Montserrat({
  subsets: ['latin'],
  variable: '--font-montserrat',
  weight: ['400', '700', '900'],
});

async function resolveMetadataBase(): Promise<URL | undefined> {
  const candidates = [
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
  ];
  for (const candidate of candidates) {
    if (!candidate?.trim()) continue;
    try {
      return new URL(candidate.trim());
    } catch {
      // Try next candidate
    }
  }
  try {
    const h = await headers();
    const host = h.get('x-forwarded-host')?.split(',')[0].trim() || h.get('host')?.trim();
    if (host) {
      const proto = h.get('x-forwarded-proto')?.split(',')[0].trim() || (host.includes('localhost') || host.startsWith('127.') ? 'http' : 'https');
      return new URL(`${proto}://${host}`);
    }
  } catch {
    // Ignore outside request context
  }
  return undefined;
}

export async function generateMetadata(): Promise<Metadata> {
  const metadataBase = await resolveMetadataBase();
  const fullTitle = `${COMPANY_NAME} | ${COMPANY_TAGLINE}`;

  return {
    metadataBase,
    title: {
      default: fullTitle,
      template: `%s | ${COMPANY_NAME}`,
    },
    description: COMPANY_DESCRIPTION,
    applicationName: COMPANY_NAME,
    manifest: '/manifest.json',
    icons: {
      icon: [
        { url: '/favicon.ico', sizes: 'any' },
        { url: '/icon-192x192.png', sizes: '192x192', type: 'image/png' },
        { url: '/icon-512x512.png', sizes: '512x512', type: 'image/png' },
      ],
      shortcut: ['/favicon.ico'],
      apple: [{ url: '/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
    },
    appleWebApp: {
      capable: true,
      title: COMPANY_NAME,
      statusBarStyle: 'black-translucent',
    },
    openGraph: {
      type: 'website',
      locale: 'es_VE',
      siteName: COMPANY_NAME,
      title: fullTitle,
      description: COMPANY_DESCRIPTION,
      images: [
        {
          url: SYSTEM_OG_IMAGE,
          width: 1200,
          height: 630,
          type: 'image/jpeg',
          alt: fullTitle,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: fullTitle,
      description: COMPANY_DESCRIPTION,
      images: [SYSTEM_OG_IMAGE],
    },
  };
}

export const viewport: Viewport = {
  themeColor: '#0057B8',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: COMPANY_NAME,
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'All',
  description: COMPANY_DESCRIPTION,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es" suppressHydrationWarning className={montserrat.variable}>
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body
        suppressHydrationWarning
        className={cn(
          'antialiased font-sans min-h-screen bg-[#1A1D23] text-foreground selection:bg-[#0070E0] selection:text-white',
          montserrat.className
        )}
      >
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
