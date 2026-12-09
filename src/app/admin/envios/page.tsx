import type { Metadata } from 'next';
import { connection } from 'next/server';
import { getShipmentHistory } from '@/features/shipments/actions';
import ShipmentHistory from '@/features/shipments/components/shipment-history';
import ActiveShipmentCard from '@/features/shipments/components/active-shipment-card';
import ImportShipmentDialog from '@/features/shipments/components/import-shipment-dialog';
import CatalogUpload from '@/features/catalog/catalog-upload';
import { validShipmentDate } from '@/features/shipments/import/format';

export const metadata: Metadata = { title: 'Envíos | Admin | City Recepción' };
export const instant = false;

export default async function AdminEnviosPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const params = await searchParams;
  const text = (name: string) => typeof params[name] === 'string' ? params[name].trim().slice(0, 120) : '';
  const pageNumber = Number(text('page'));
  const filters = {
    page: Number.isInteger(pageNumber) && pageNumber >= 1 && pageNumber <= 10000 ? pageNumber : 1,
    query: text('q'), status: ['draft', 'receiving', 'completed', 'cancelled'].includes(text('status')) ? text('status') : '',
    date: validShipmentDate(text('date')) ? text('date') : '', destination: text('destination'),
  };
  const { page, featured } = await getShipmentHistory(filters);
  return <div className="space-y-6">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-2xl font-bold text-white">Gestión de envíos</h1>
      <ImportShipmentDialog />
    </header>
    {featured?.[0] && <ActiveShipmentCard shipment={featured[0]} />}
    {featured === null && <p role="alert" className="text-amber-200">No se pudo consultar la remesa activa.</p>}
    {page && <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2" aria-label="Totales de todos los envíos">
      {Object.entries({
        'Cajas esperadas': page.stats.totalExpected, 'Cajas recibidas': page.stats.totalReceived,
        'En recepción': page.stats.receiving, 'Completados': page.stats.completed,
      }).map(([label, value]) => <div key={label} className="card-base p-3">
        <dt className="text-sm text-slate-300">{label}</dt><dd className="text-xl font-semibold tabular-nums">{value}</dd>
      </div>)}
    </dl>}
    <CatalogUpload />
    <ShipmentHistory filters={filters} shipments={page?.shipments} count={page?.count} total={page?.stats.total} />
  </div>;
}
