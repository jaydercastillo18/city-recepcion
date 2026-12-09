'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import type { Shipment, ShipmentItem } from '@/types';
import { boxDifference, receptionStats } from '@/lib/reception';
import { searchItems } from '@/lib/search/search';
import CameraScanner from './camera-scanner';
import { useReceptionItems } from '../hooks/use-reception-items';
import ShipmentHeader from './shipment-header';

export default function QuickReceptionClient({ shipment, initialItems, initialIncidents, isAdmin }: {
  shipment: Shipment; initialItems: ShipmentItem[]; initialIncidents: number; isAdmin?: boolean;
}) {
  const { items, updateItem, status, incidentCount, refresh, refreshing, refreshError } =
    useReceptionItems(shipment.id, initialItems, shipment.status, initialIncidents);
  const [query, setQuery] = useState('');
  const [showItems, setShowItems] = useState(false);
  const [limit, setLimit] = useState(40);
  const stats = useMemo(() => receptionStats(items), [items]);
  const listed = useMemo(() => showItems ? searchItems(query.trim() ? items : items.filter(item => item.received_boxes < item.expected_boxes), query) : [], [items, query, showItems]);

  return <div className="max-w-4xl mx-auto space-y-4">
    <Link className="btn-ghost min-h-12" href={`/recepcion/${shipment.id}`}>Recepción normal</Link>
    <ShipmentHeader shipment={{ ...shipment, status }} stats={stats} incidentCount={incidentCount} isAdmin={isAdmin} />
    {status === 'receiving' && <CameraScanner quick isAdmin={isAdmin} shipmentId={shipment.id} items={items}
      onUpdate={updateItem} />}
    <button className="btn-ghost min-h-11" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? 'Actualizando…' : 'Actualizar cantidades'}</button>
    {refreshError && <p role="alert" className="text-amber-200">No se pudieron actualizar las cantidades.</p>}
    <details className="card-base p-4 space-y-3" onToggle={event => setShowItems(event.currentTarget.open)}>
      <summary className="cursor-pointer py-2 font-medium text-fuchsia-200">Productos pendientes ({stats.total_pending + stats.total_partial})</summary>
      {showItems && <>
        <input className="input-search" type="search" aria-label="Buscar productos" placeholder="Código, producto o proveedor" value={query}
          onChange={event => { setQuery(event.target.value); setLimit(40); }} />
        <ul className="divide-y divide-slate-800">
          {listed.slice(0, limit).map(item => <li key={item.id} className="flex justify-between gap-3 py-3 text-sm">
            <span className="min-w-0 break-words">{item.code_original} · {item.product_name}</span>
            <span className="shrink-0 text-slate-300">{Math.max(0, boxDifference(item.expected_boxes, item.received_boxes))} faltan</span>
          </li>)}
        </ul>
        {listed.length === 0 && <p className="text-sm text-slate-300">Sin resultados.</p>}
        {listed.length > limit && <button className="btn-ghost min-h-12" onClick={() => setLimit(limit + 40)}>Mostrar más</button>}
      </>}
    </details>
  </div>;
}
