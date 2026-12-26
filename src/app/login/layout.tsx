import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { COMPANY_DESCRIPTION, COMPANY_NAME, COMPANY_TAGLINE, SYSTEM_OG_IMAGE } from '@/lib/constants';

export const metadata: Metadata = {
  title: 'Ingresar',
  description: COMPANY_DESCRIPTION,
  openGraph: {
    type: 'website',
    siteName: COMPANY_NAME,
    title: `Ingresar | ${COMPANY_NAME}`,
    description: COMPANY_DESCRIPTION,
    images: [
      {
        url: SYSTEM_OG_IMAGE,
        width: 1200,
        height: 630,
        type: 'image/jpeg',
        alt: `${COMPANY_NAME} | ${COMPANY_TAGLINE}`,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `Ingresar | ${COMPANY_NAME}`,
    description: COMPANY_DESCRIPTION,
    images: [SYSTEM_OG_IMAGE],
  },
};

export default function LoginLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
