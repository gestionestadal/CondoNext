import { NextResponse } from 'next/server';
import { COMPANY_NAME } from '@/lib/constants';
import { getServerEditionMetadata } from '@/lib/edition-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Public edition metadata endpoint.
 * Allows external CRM catalogs and the login screen to inspect whether
 * this Vercel deployment is running in 'full' or 'demo' edition without exposing secrets.
 */
export async function GET() {
  const info = getServerEditionMetadata();
  return NextResponse.json(
    {
      product: COMPANY_NAME,
      ...info,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
      },
    }
  );
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
