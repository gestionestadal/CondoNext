'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { signOutSession } from '@/lib/turso/session-client';
import { sessionClient } from '@/lib/turso/connection';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Building2, ArrowRight, ArrowLeft, Loader2, ShieldCheck, Plus, RefreshCw, LogOut } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';

export default function SuperAdminCondosPage() {
  const [condos, setCondos] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [startingSupport, setStartingSupport] = useState<string | null>(null);
  const router = useRouter();
  const { toast } = useToast();

  const load = async () => {
    setRefreshing(true);
    try {
      const r = await fetch('/api/super-admin/condos', { credentials: 'same-origin', cache: 'no-store' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'No se pudo consultar el directorio.');
      setCondos(d.condos || []);
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Error de conexión', description: e.message });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const toggle = async (c: any) => {
    try {
      const status = c.status === 'active' ? 'suspended' : 'active';
      const r = await fetch('/api/super-admin/condos', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ condoId: c.id, status }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'No se pudo cambiar el estado.');
      setCondos((old) => old.map((x) => (x.id === c.id ? { ...x, status } : x)));
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Error', description: e.message });
    }
  };

  const enterSupport = async (condoId: string) => {
    setStartingSupport(condoId);
    try {
      const response = await fetch('/api/super-admin/support/context', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ condoId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo abrir el condominio.');
      window.location.assign('/' + condoId + '/admin/dashboard');
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'No se pudo iniciar soporte', description: error.message });
      setStartingSupport(null);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await signOutSession(sessionClient);
      await fetch('/api/super-admin/support/context', { method: 'DELETE', credentials: 'same-origin' });
      localStorage.removeItem('activeCondoId');
      localStorage.removeItem('workingCondoId');
      localStorage.removeItem('support_condo_id');
      localStorage.removeItem('support_mode_id');
      localStorage.removeItem('activeCondoId');
      localStorage.removeItem('workingCondoId');
      localStorage.removeItem('userRole');
      localStorage.removeItem('efasUserId');
      localStorage.removeItem('efasSessionUser');
      localStorage.removeItem('efasSessionCachedAt');
      router.replace('/welcome');
    } catch {
      toast({ variant: 'destructive', title: 'Error', description: 'No se pudo cerrar la sesión.' });
      setLoggingOut(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Loader2 className="h-10 w-10 animate-spin text-amber-500" />
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto font-montserrat min-h-screen">
      <div className="mb-10 flex flex-col md:flex-row md:items-end justify-between gap-6">
        <div>
          <div className="flex items-center gap-2 text-amber-500 mb-2">
            <ShieldCheck className="h-5 w-5" />
            <span className="text-xs font-black uppercase tracking-[0.4em]">Gestión de condominios</span>
          </div>
          <h1 className="text-4xl md:text-6xl font-black uppercase italic tracking-tighter">
            Condo<span className="text-amber-500">minios</span>
          </h1>
          <p className="text-muted-foreground font-bold uppercase text-xs tracking-widest mt-4">
            Directorio operativo de comunidades · El Centro de Control concentra la gestión SaaS, planes, pagos, CRM y soporte.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => router.push('/super-admin')} className="font-black uppercase text-xs">
            <ArrowLeft className="h-4 w-4 mr-2" />Volver al Centro de Control
          </Button>
          <Button variant="outline" onClick={() => void load()} disabled={refreshing}>
            <RefreshCw className={'h-4 w-4 mr-2 ' + (refreshing ? 'animate-spin' : '')} />
            Actualizar
          </Button>
          <Button
            onClick={() => router.push('/super-admin/condominios/nuevo')}
            className="font-black uppercase text-xs bg-amber-500 hover:bg-amber-600 text-white"
          >
            <Plus className="h-4 w-4 mr-2" />
            Registrar nuevo
          </Button>
          <Button
            variant="destructive"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
            className="font-black uppercase text-xs"
          >
            {loggingOut ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <LogOut className="h-4 w-4 mr-2" />}
            Cerrar sesión
          </Button>
        </div>
      </div>

      <div className="grid gap-4">
        {condos.map((c) => (
          <Card
            key={c.id}
            className="p-5 md:p-7 flex flex-col md:flex-row md:items-center justify-between gap-4 border border-white/10 bg-card/50"
          >
            <div className="flex items-start gap-4">
              <div className="rounded-2xl bg-amber-500/10 p-3">
                <Building2 className="h-6 w-6 text-amber-500" />
              </div>
              <div>
                <h2 className="font-black text-xl uppercase">{c.name || c.nombre}</h2>
                <p className="text-xs text-muted-foreground font-mono mt-1">{c.id}</p>
                <p className="text-xs mt-2">
                  Creado: {c.createdAt ? new Date(c.createdAt).toLocaleDateString() : '—'} · Estado:{' '}
                  <span className={c.status === 'active' ? 'text-emerald-500' : 'text-red-500'}>{c.status}</span>
                </p>
              </div>
            </div>
            <div className="flex gap-2 flex-wrap">
              <Button variant="outline" onClick={() => void toggle(c)}>
                {c.status === 'active' ? 'Suspender' : 'Reactivar'}
              </Button>
              {c.status === 'active' && (
                <Button
                  onClick={() => void enterSupport(c.id)}
                  disabled={startingSupport === c.id}
                >
                  {startingSupport === c.id ? 'Abriendo…' : 'Gestionar'} <ArrowRight className="h-4 w-4 ml-2" />
                </Button>
              )}
            </div>
          </Card>
        ))}
        {!condos.length && (
          <Card className="p-10 text-center text-muted-foreground">
            No hay condominios registrados en el registro central.
          </Card>
        )}
      </div>
    </div>
  );
}
