import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import type { ShipmentWithQuantities } from '@/types';
import { calcProgress, formatDate, formatPercent } from '@/lib/utils';

export default function ActiveShipmentCard({ shipment }: { shipment: ShipmentWithQuantities }) {
  const receiving = shipment.status === 'receiving';
  const progress = calcProgress(shipment.valid_boxes, shipment.total_expected_boxes);
  const quantities = [
    ['Esperadas', shipment.total_expected_boxes], ['Recibidas', shipment.total_received_boxes],
    ['Faltantes', shipment.missing_boxes], ['Excedentes', shipment.excess_boxes],
  ];

  return <article className="card-base p-4 sm:p-5 space-y-4 border-purple-800">
    <div className="space-y-1">
      <div className="flex flex-wrap justify-between items-center gap-2 text-sm text-slate-300">
        <span>{receiving ? 'En recepción' : 'Borrador'} · {formatDate(shipment.shipment_date)}</span>
        <span className="font-mono break-all">{shipment.shipment_number}</span>
      </div>
      <h2 className="text-xl font-bold break-words text-white">{shipment.destination}</h2>
    </div>
    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      {quantities.map(([label, value]) => <div key={label} className="rounded-lg border border-slate-700 bg-slate-900 p-2.5">
        <dt className="text-sm text-slate-300">{label}</dt>
        <dd className="text-xl font-semibold tabular-nums break-words">{value}</dd>
      </div>)}
    </dl>
    <div className="space-y-1">
      <div className="flex justify-between gap-3 text-sm"><span>Progreso de recepción</span><strong>{shipment.total_expected_boxes ? formatPercent(progress) : 'Sin cajas esperadas'}</strong></div>
      <progress className="block w-full h-2 accent-fuchsia-500" max={100} value={progress} aria-label="Progreso de recepción" />
    </div>
    <Link href={`/recepcion/${shipment.id}${receiving ? '/rapida' : ''}`} prefetch={false} className="btn-primary min-h-12 w-full justify-between">
      {receiving ? 'Iniciar recepción' : 'Abrir envío'} <ArrowRight className="size-5" aria-hidden="true" />
    </Link>
  </article>;
}
