import Link from 'next/link';
import Form from 'next/form';
import type { ShipmentWithQuantities } from '@/types';
import { calcProgress, formatDate, formatPercent, getShipmentStatusLabel } from '@/lib/utils';
import DeleteShipmentDialog from './delete-shipment-dialog';
import ShipmentReportButtons from '@/features/reception/components/shipment-report-buttons';

const states = [
  ['', 'Todos'], ['receiving', 'En recepción'], ['completed', 'Completados'],
  ['draft', 'Borradores'], ['cancelled', 'Cancelados'],
];

function ShipmentRow({ shipment }: { shipment: ShipmentWithQuantities }) {
  return <article className="card-base p-3 sm:p-4">
    <Link href={`/recepcion/${shipment.id}`} prefetch={false} className="flex flex-wrap justify-between gap-3 rounded-lg focus-visible:ring-2 focus-visible:ring-fuchsia-300">
      <div className="min-w-0">
        <h3 className="font-semibold text-white break-words">{shipment.destination}</h3>
        <p className="text-sm text-slate-300 break-words">{formatDate(shipment.shipment_date)} · {shipment.shipment_number}</p>
        <p className="text-sm text-fuchsia-200">
          {shipment.finalized_with_shortage ? `Cerrado con ${shipment.missing_boxes_at_finalization} faltantes` : getShipmentStatusLabel(shipment.status)}
        </p>
      </div>
      <div className="text-sm tabular-nums">
        <p className="font-semibold">{shipment.total_received_boxes} / {shipment.total_expected_boxes} cajas</p>
        <p className="text-slate-300">{shipment.total_expected_boxes ? formatPercent(calcProgress(shipment.valid_boxes, shipment.total_expected_boxes)) : 'Sin cajas esperadas'}</p>
      </div>
    </Link>
    <details className="mt-2 border-t border-slate-800">
      <summary className="cursor-pointer py-2 text-sm font-medium text-slate-300">Acciones del envío</summary>
      {shipment.source_file_name && <p className="text-sm text-slate-300 break-words mb-2">{shipment.source_file_name}</p>}
      <div className="flex items-center flex-wrap gap-2">
        <ShipmentReportButtons shipmentId={shipment.id} shipmentNumber={shipment.shipment_number} destination={shipment.destination}
          status={shipment.status} finalizedWithShortage={shipment.finalized_with_shortage} isAdmin variant="compact" />
        <DeleteShipmentDialog shipmentId={shipment.id} />
      </div>
    </details>
  </article>;
}

type Filters = { page: number; query: string; date: string; status: string; destination: string };

export default function ShipmentHistory({ shipments, filters, count = 0, total = 0 }: {
  shipments?: ShipmentWithQuantities[]; filters: Filters; count?: number; total?: number;
}) {
  function href(page: number) {
    const params = new URLSearchParams({ page: String(page) });
    for (const [key, value] of Object.entries({ q: filters.query, date: filters.date, status: filters.status, destination: filters.destination })) {
      if (value) params.set(key, value);
    }
    return `/admin/envios?${params}`;
  }
  const pages = Math.max(1, Math.min(10000, Math.ceil(count / 20)));

  return <section className="space-y-3" aria-labelledby="shipment-history-title">
    <h2 id="shipment-history-title" className="text-lg font-bold text-white">Historial de envíos</h2>
    <Form action="/admin/envios" prefetch={false} key={href(1)} className="card-base p-4 grid gap-3 sm:grid-cols-2">
      <label className="text-sm text-slate-200">Buscar envío<input name="q" type="search" className="import-input" defaultValue={filters.query} maxLength={120} placeholder="Número, destino o fecha" /></label>
      <label className="text-sm text-slate-200">Estado<select className="import-input" name="status" defaultValue={filters.status}>
        {states.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label className="text-sm text-slate-200">Fecha<input name="date" type="date" className="import-input" defaultValue={filters.date} /></label>
      <label className="text-sm text-slate-200">Destino<input name="destination" type="search" className="import-input" defaultValue={filters.destination} maxLength={120} /></label>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary min-h-12" type="submit">Aplicar filtros</button>
        <Link href="/admin/envios" className="btn-ghost min-h-12">Limpiar</Link>
      </div>
    </Form>
    {shipments ? <>
      <p className="text-sm text-slate-300" role="status">{count} de {total} envíos · Página {filters.page} de {pages}</p>
      {shipments.map(shipment => <ShipmentRow key={shipment.id} shipment={shipment} />)}
      {!shipments.length && <p className="card-base p-4 text-slate-300">No hay envíos en esta página.</p>}
      {(filters.page > 1 || pages > 1) && <nav aria-label="Páginas del historial" className="flex flex-wrap gap-2">
        {filters.page > 1 && <Link className="btn-ghost min-h-12" href={href(filters.page - 1)} prefetch={false}>Anterior</Link>}
        {filters.page < pages && <Link className="btn-ghost min-h-12" href={href(filters.page + 1)} prefetch={false}>Siguiente</Link>}
      </nav>}
    </> : <p role="alert" className="card-base p-4 text-amber-200">No se pudo cargar el historial. <Link href={href(filters.page)} className="underline">Reintentar</Link></p>}
  </section>;
}
