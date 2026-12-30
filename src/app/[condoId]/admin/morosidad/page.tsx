'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/hooks/use-auth';
import { db } from '@/lib/turso/connection';
import { collection, doc, getDoc, getDocs } from '@/lib/turso/document-store';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AlertCircle, RefreshCw, Printer, WalletCards, Users, Home, TrendingUp } from 'lucide-react';

type Property = {
  street?: string; house?: string; tower?: string; towerName?: string;
  building?: string; buildingName?: string; apartment?: string; unit?: string;
};
type Owner = { id: string; name?: string; displayName?: string; role?: string; properties?: Property[] };
type Debt = {
  id: string; ownerId?: string; property?: Property; year?: number; month?: number;
  amountUSD?: number; paidAmountUSD?: number; pendingUSD?: number; status?: string; description?: string; createdAt?: any; street?: string; house?: string; tower?: string; building?: string; apartment?: string;
};
type Row = { key: string; location: string; unit: string; owner: string; ownerId: string; amount: number; months: number; oldest: number; periods: string[]; aging: { one: number; twoThree: number; fourSix: number; overSix: number } };

const money = (value: number) => new Intl.NumberFormat('es-VE', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value);
const months = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

function ageMonths(year?: number, month?: number, createdAt?: any) {
  let start: Date | null = null;
  if (year && month && month >= 1 && month <= 12) start = new Date(year, month - 1, 1);
  else if (createdAt) {
    const value = typeof createdAt?.toDate === 'function' ? createdAt.toDate() : new Date(createdAt);
    if (!Number.isNaN(value.getTime())) start = new Date(value.getFullYear(), value.getMonth(), 1);
  }
  if (!start) return 0;
  const now = new Date();
  return Math.max(0, (now.getFullYear() - start.getFullYear()) * 12 + now.getMonth() - start.getMonth());
}

export default function MorosidadPage() {
  const { activeCondoId } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [totalOwners, setTotalOwners] = useState(0);
  const [structure, setStructure] = useState<{type:string;hasTowers:boolean;towers:string[];buildings:string[]}>({
    type: 'streets-houses', hasTowers: false, towers: [], buildings: []
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [locationFilter, setLocationFilter] = useState('all');

  const load = useCallback(async () => {
    if (!activeCondoId) return;
    setLoading(true);
    setError('');
    try {
      const ownersCollection = activeCondoId === 'condo_01' ? 'owners' : 'propietarios';
      const [ownersSnapshot, debtsSnapshot, extraordinarySnapshot, settingsSnapshot] = await Promise.all([
        getDocs(collection(db, 'condominios', activeCondoId, ownersCollection)),
        getDocs(collection(db, 'condominios', activeCondoId, 'debts')),
        getDocs(collection(db, 'condominios', activeCondoId, 'owner_extraordinary_debts')),
        getDoc(doc(db, 'condominios', activeCondoId, 'config', 'mainSettings')),
      ]);
      const owners = new Map<string, Owner>();
      ownersSnapshot.forEach((item: any) => {
        const value = item.data() as Owner;
        if (value.role === 'propietario' || !value.role) owners.set(item.id, { ...value, id: item.id });
      });
      setTotalOwners(owners.size);
      const settings = settingsSnapshot.exists() ? settingsSnapshot.data() : {};
      const nextStructure = {
        type: settings.propertyStructure?.type || 'streets-houses',
        hasTowers: Boolean(settings.propertyStructure?.hasTowers),
        towers: Array.isArray(settings.propertyStructure?.towers) ? settings.propertyStructure.towers : [],
        buildings: Array.isArray(settings.propertyStructure?.buildings) ? settings.propertyStructure.buildings : [],
      };
      setStructure(nextStructure);

      const grouped = new Map<string, Row>();
      const allDebtDocs = [
        ...debtsSnapshot.docs.map((item: any) => ({ id: item.id, data: item.data(), extraordinary: false })),
        ...extraordinarySnapshot.docs.map((item: any) => ({ id: item.id, data: item.data(), extraordinary: true })),
      ];
      allDebtDocs.forEach(({ id, data, extraordinary }) => {
        const debt = { id, ...data } as Debt;
        const status = String(debt.status || '').toLowerCase();
        if (status === 'paid' || status === 'pagada') return;
        const amount = debt.pendingUSD !== undefined
          ? Math.max(0, Number(debt.pendingUSD || 0))
          : Math.max(0, Number(debt.amountUSD || 0) - Number(debt.paidAmountUSD || 0));
        if (!Number.isFinite(amount) || amount <= 0) return;
        const owner = debt.ownerId ? owners.get(debt.ownerId) : undefined;
        const rawProperty = debt.property && typeof debt.property === 'object' ? debt.property : {};
        const property: Property = {
          ...rawProperty,
          street: rawProperty.street || debt.street,
          house: rawProperty.house || debt.house,
          tower: rawProperty.tower || debt.tower,
          building: rawProperty.building || debt.building,
          apartment: rawProperty.apartment || debt.apartment,
        };
        const resolvedProperty = Object.values(property).some(value => Boolean(value)) ? property : (owner?.properties?.[0] || {});
        const isBuilding = nextStructure.type === 'buildings-apartments';
        const location = isBuilding
          ? String(resolvedProperty.tower || resolvedProperty.towerName || resolvedProperty.building || resolvedProperty.buildingName || 'Sin edificio/torre')
          : String(resolvedProperty.street || 'Sin calle');
        const unit = isBuilding
          ? String(resolvedProperty.apartment || resolvedProperty.unit || resolvedProperty.house || 'Sin apartamento')
          : String(resolvedProperty.house || 'Sin casa');
        const key = [location, unit, debt.ownerId || 'sin-propietario'].join('|');
        const age = ageMonths(debt.year, debt.month, debt.createdAt);
        const period = debt.month && debt.year
          ? months[debt.month - 1] + ' ' + debt.year
          : String(debt.description || (extraordinary ? 'Cuota extraordinaria' : 'Cargo pendiente'));
        const current = grouped.get(key) || {
          key, location, unit, owner: owner?.name || owner?.displayName || 'Propietario sin nombre',
          ownerId: debt.ownerId || '', amount: 0, months: 0, oldest: 0, periods: [], aging: { one: 0, twoThree: 0, fourSix: 0, overSix: 0 }
        };
        current.amount += amount;
        current.months += 1;
        current.oldest = Math.max(current.oldest, age);
        if (age <= 1) current.aging.one += amount;
        else if (age <= 3) current.aging.twoThree += amount;
        else if (age <= 6) current.aging.fourSix += amount;
        else current.aging.overSix += amount;
        if (!current.periods.includes(period)) current.periods.push(period);
        grouped.set(key, current);
      });
      setRows(Array.from(grouped.values()).map(row => ({ ...row, periods: row.periods.sort() }))
        .sort((a,b) => b.amount - a.amount));
    } catch (e: any) {
      setError(e?.message || 'No se pudieron consultar las deudas del condominio.');
    } finally {
      setLoading(false);
    }
  }, [activeCondoId]);

  useEffect(() => { void load(); }, [load]);

  const locations = useMemo(() => Array.from(new Set(rows.map(row => row.location))).sort(), [rows]);
  const filtered = useMemo(() => rows.filter(row => {
    const matchesLocation = locationFilter === 'all' || row.location === locationFilter;
    const term = search.trim().toLowerCase();
    const matchesSearch = !term || [row.location,row.unit,row.owner,row.ownerId].some(value => value.toLowerCase().includes(term));
    return matchesLocation && matchesSearch;
  }), [rows, locationFilter, search]);
  const totalDebt = filtered.reduce((sum,row) => sum + row.amount, 0);
  const debtorCount = new Set(filtered.map(row => row.ownerId || row.key)).size;
  const totalDebtors = new Set(rows.map(row => row.ownerId || row.key)).size;
  const delinquencyRate = totalOwners > 0 ? (totalDebtors / totalOwners) * 100 : 0;
  const overdueProperties = filtered.length;
  const aging = [
    { label: 'Hasta 1 mes', amount: filtered.reduce((sum,r) => sum + r.aging.one, 0) },
    { label: '2–3 meses', amount: filtered.reduce((sum,r) => sum + r.aging.twoThree, 0) },
    { label: '4–6 meses', amount: filtered.reduce((sum,r) => sum + r.aging.fourSix, 0) },
    { label: 'Más de 6 meses', amount: filtered.reduce((sum,r) => sum + r.aging.overSix, 0) },
  ];
  const locationTotals = useMemo(() => {
    const totals = new Map<string, { location: string; amount: number; properties: Set<string>; owners: Set<string> }>();
    filtered.forEach(row => {
      const item = totals.get(row.location) || { location: row.location, amount: 0, properties: new Set<string>(), owners: new Set<string>() };
      item.amount += row.amount;
      item.properties.add(row.unit);
      item.owners.add(row.ownerId || row.key);
      totals.set(row.location, item);
    });
    return Array.from(totals.values()).sort((a,b) => b.amount - a.amount);
  }, [filtered]);
  const title = structure.type === 'buildings-apartments'
    ? (structure.hasTowers ? 'Morosidad por torre y apartamento' : 'Morosidad por edificio y apartamento')
    : 'Morosidad por calle y casa';

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 md:p-6 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-black uppercase tracking-widest text-primary">Control financiero</p>
          <h1 className="mt-1 text-3xl font-black uppercase tracking-tight">Estadísticas de morosidad</h1>
          <p className="mt-1 text-sm text-muted-foreground">{title}. Los saldos se calculan con las deudas pendientes registradas.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw className={loading ? 'mr-2 h-4 w-4 animate-spin' : 'mr-2 h-4 w-4'}/>Actualizar</Button>
          <Button onClick={() => window.print()} disabled={loading}><Printer className="mr-2 h-4 w-4"/>Imprimir / Guardar PDF</Button>
        </div>
      </div>

      {error && <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"><AlertCircle className="h-4 w-4"/>{error}</div>}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card><CardContent className="flex items-center gap-4 p-5"><WalletCards className="h-8 w-8 text-destructive"/><div><p className="text-xs text-muted-foreground">Saldo pendiente</p><p className="text-2xl font-black">{money(totalDebt)}</p></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-4 p-5"><Users className="h-8 w-8 text-primary"/><div><p className="text-xs text-muted-foreground">Propietarios morosos</p><p className="text-2xl font-black">{debtorCount}</p></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-4 p-5"><Home className="h-8 w-8 text-primary"/><div><p className="text-xs text-muted-foreground">Inmuebles con deuda</p><p className="text-2xl font-black">{overdueProperties}</p></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-4 p-5"><TrendingUp className="h-8 w-8 text-amber-500"/><div><p className="text-xs text-muted-foreground">Morosidad de propietarios</p><p className="text-2xl font-black">{delinquencyRate.toFixed(1)}%</p><p className="text-xs text-muted-foreground">{totalDebtors} de {totalOwners} propietarios</p></div></CardContent></Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Antigüedad de la morosidad</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {aging.map(item => <div key={item.label} className="rounded-xl bg-muted/50 p-4"><p className="text-xs text-muted-foreground">{item.label}</p><p className="text-xl font-black">{money(item.amount)}</p><p className="text-xs text-muted-foreground">saldo adeudado</p></div>)}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Morosidad agrupada por {structure.type === 'buildings-apartments' ? (structure.hasTowers ? 'torre' : 'edificio') : 'calle'}</CardTitle></CardHeader>
        <CardContent>
          {locationTotals.length ? <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs uppercase text-muted-foreground"><th className="p-3">Ubicación</th><th className="p-3">Inmuebles morosos</th><th className="p-3">Propietarios</th><th className="p-3 text-right">Deuda total</th></tr></thead><tbody>{locationTotals.map(item => <tr key={item.location} className="border-b"><td className="p-3 font-semibold">{item.location}</td><td className="p-3">{item.properties.size}</td><td className="p-3">{item.owners.size}</td><td className="p-3 text-right font-black">{money(item.amount)}</td></tr>)}</tbody></table></div> : <p className="py-5 text-sm text-muted-foreground">No hay ubicaciones con deudas pendientes.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Detalle y ranking de morosidad</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-[1fr_260px]">
            <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar propietario, calle, torre, edificio o apartamento..."/>
            <select className="h-10 rounded-full border border-input bg-background px-4 text-sm" value={locationFilter} onChange={e => setLocationFilter(e.target.value)}>
              <option value="all">Todas las ubicaciones</option>
              {locations.map(location => <option key={location} value={location}>{location}</option>)}
            </select>
          </div>
          {loading ? <p className="py-8 text-center text-sm text-muted-foreground">Consultando deudas y propietarios...</p> :
            filtered.length ? <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs uppercase text-muted-foreground"><th className="p-3">Ubicación</th><th className="p-3">Inmueble</th><th className="p-3">Propietario</th><th className="p-3">Períodos adeudados</th><th className="p-3">Antigüedad</th><th className="p-3 text-right">Saldo</th></tr></thead><tbody>
              {filtered.map(row => <tr key={row.key} className="border-b"><td className="p-3 font-semibold">{row.location}</td><td className="p-3">{row.unit}</td><td className="p-3">{row.owner}</td><td className="p-3">{row.periods.join(', ')}</td><td className="p-3"><Badge variant={row.oldest > 3 ? 'destructive' : 'secondary'}>{row.oldest} mes(es)</Badge></td><td className="p-3 text-right font-black">{money(row.amount)}</td></tr>)}
            </tbody></table></div> : <p className="py-8 text-center text-sm text-muted-foreground">{loading ? 'Cargando...' : 'No hay deudas pendientes para los filtros seleccionados.'}</p>}
        </CardContent>
      </Card>
      <style jsx global>{`@media print { nav, header, aside, button { display: none !important; } body { background: white !important; } main { padding: 0 !important; } }`}</style>
    </div>
  );
}
