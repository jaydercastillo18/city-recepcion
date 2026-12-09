import { Suspense } from 'react';
import { connection } from 'next/server';
import { getActiveShipments } from '@/features/shipments/actions';
import ActiveShipmentCard from '@/features/shipments/components/active-shipment-card';

export const instant = false;

async function ShipmentsList() {
  await connection();
  const shipments = await getActiveShipments();
  if (!shipments) return <p role="alert" className="card-base p-4 text-amber-200">No se pudieron consultar los envíos. Recarga la página para reintentar.</p>;
  if (!shipments.length) return <p className="card-base p-4 text-slate-300">No hay envíos activos.</p>;
  return <div className="grid gap-4 lg:grid-cols-2">
    {shipments.map(shipment => <ActiveShipmentCard key={shipment.id} shipment={shipment} />)}
  </div>;
}

export default function RecepcionPage() {
  return <div className="space-y-4">
    <h1 className="text-2xl font-bold text-white">Envíos activos</h1>
    <Suspense fallback={<p role="status" className="text-slate-300">Cargando envíos…</p>}><ShipmentsList /></Suspense>
  </div>;
}
