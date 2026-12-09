'use client';

import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronRight, ClipboardList, History, PackageSearch, RefreshCw, X } from 'lucide-react';
import type { Shipment, ShipmentItem, ShipmentStats } from '@/types';
import { boxDifference, receptionStats } from '@/lib/reception';
import { calcProgress, formatDate, formatPercent } from '@/lib/utils';
import { searchItems } from '@/lib/search/search';
import { ScannerHistory, ScannerView } from './camera-scanner';
import { IndustrialHeader, IndustrialNav } from './industrial-frame';
import { useReceptionItems } from '../hooks/use-reception-items';
import { useScannerSession } from '../hooks/use-scanner-session';
import ShipmentReportButtons from './shipment-report-buttons';

type Panel = 'products' | 'more' | 'summary' | 'history';
const titles: Record<Panel, string> = {
  products: 'Productos pendientes',
  more: 'Más opciones',
  summary: 'Resumen de recepción',
  history: 'Movimientos de la sesión',
};

export default function QuickReceptionClient({ shipment, initialItems, initialIncidents, isAdmin, initialPanel, userId, catalogRevision }: {
  shipment: Shipment; initialItems: ShipmentItem[]; initialIncidents: number; isAdmin?: boolean; initialPanel?: 'products' | 'more'; userId?: string; catalogRevision?: string | null;
}) {
  const { items, updateItem, status, incidentCount, refresh, refreshing, refreshError } =
    useReceptionItems(shipment.id, initialItems, shipment.status, initialIncidents);
  const [panel, setPanel] = useState<Panel | null>(initialPanel ?? null);
  const receiving = status === 'receiving';
  const [videoRef, scanner] = useScannerSession({
    shipmentId: shipment.id, items, onUpdate: updateItem, enabled: receiving, suspended: Boolean(panel), userId, catalogRevision,
  });
  const stats = useMemo(() => receptionStats(items), [items]);
  const progress = calcProgress(stats.total_valid, stats.total_expected);
  const pending = stats.total_pending + stats.total_partial;
  const detailUrl = `/recepcion/${shipment.id}`;
  const closePanel = () => setPanel(null);

  return <main className="industrial-shell">
    <IndustrialHeader title={shipment.destination} subtitle={`${shipment.shipment_number} · ${formatDate(shipment.shipment_date)}`} />

    <div className="industrial-progress" role="group" aria-label="Progreso de recepción">
      <span><strong>{stats.total_valid}</strong> / {stats.total_expected} cajas</span>
      <progress aria-label="Cajas recibidas válidas" max={100} value={progress} />
      <strong>{formatPercent(progress)}</strong>
    </div>

    <div className="industrial-main">
      {receiving
        ? <ScannerView videoRef={videoRef} scanner={scanner} isAdmin={isAdmin} shipmentId={shipment.id} items={items} />
        : <>
          <p className="industrial-empty">La remesa está {status === 'completed' ? 'finalizada' : status === 'cancelled' ? 'cancelada' : 'en borrador'}.</p>
          {scanner.unconfirmed && <button type="button" className="industrial-button" disabled={scanner.saving} onClick={scanner.resolve}>
            Resolver el mismo movimiento
          </button>}
          {scanner.feedback ? <p role="status" className="scan-notice">{scanner.feedback.message}</p> : scanner.history.length > 0 &&
            <p role="status" className="scan-success">Último movimiento confirmado: {scanner.history[0].item.product_name}.</p>}
        </>}
    </div>

    <IndustrialNav current={panel === 'products' ? 'products' : panel ? 'more' : 'scan'} scan={closePanel}
      products={() => setPanel('products')} more={() => setPanel('more')} />

    {panel && <ReceptionSheet title={titles[panel]} onClose={closePanel}>
      {panel === 'products' && <PendingProducts items={items} pending={pending}
        onSelect={receiving && !scanner.pending && !scanner.unconfirmed ? item => { scanner.select(item); closePanel(); } : undefined} />}
      {panel === 'more' && <div className="industrial-menu">
        <button type="button" onClick={() => setPanel('summary')}><ClipboardList size={21} aria-hidden="true" /> Resumen de recepción <ChevronRight aria-hidden="true" size={18} /></button>
        <button type="button" onClick={() => setPanel('history')}><History size={21} aria-hidden="true" /> Movimientos de la sesión <ChevronRight aria-hidden="true" size={18} /></button>
        <button type="button" disabled={refreshing} onClick={() => { void refresh(); void scanner.refreshCatalog(); }}><RefreshCw size={21} aria-hidden="true" /> {refreshing ? 'Actualizando…' : 'Actualizar cantidades'}</button>
        {refreshError && <p role="alert" className="scan-notice">No se pudieron actualizar las cantidades.</p>}
        <Link href={detailUrl} prefetch={false}><PackageSearch size={21} aria-hidden="true" /> Recepción normal e incidencias <ChevronRight aria-hidden="true" size={18} /></Link>
      </div>}
      {panel === 'history' && <ScannerHistory scanner={scanner} />}
      {panel === 'summary' && <ReceptionSummary shipment={{ ...shipment, status }} stats={stats} incidentCount={incidentCount}
        isAdmin={isAdmin} onStatusChanged={() => void refresh()} />}
    </ReceptionSheet>}
  </main>;
}

function ReceptionSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="industrial-overlay" />
      <Dialog.Content className="industrial-sheet">
        <header>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close className="industrial-icon" aria-label="Cerrar panel"><X size={21} /></Dialog.Close>
        </header>
        <Dialog.Description className="sr-only">Opciones de la remesa en curso.</Dialog.Description>
        <div className="industrial-sheet-body">{children}</div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function PendingProducts({ items, pending, onSelect }: {
  items: ShipmentItem[]; pending: number; onSelect?: (item: ShipmentItem) => void;
}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const remaining = useMemo(() => items.filter(item => item.received_boxes < item.expected_boxes), [items]);
  const listed = useMemo(() => searchItems(remaining, query), [remaining, query]);

  return <div className="industrial-products">
    <div className="industrial-product-search">
      <input className="industrial-input" type="search" aria-label="Buscar productos" placeholder="Código, producto o proveedor"
        value={query} onChange={event => { setQuery(event.target.value); setLimit(30); }} />
      <p role="status">{query ? `${listed.length} de ` : ''}{pending} pendientes</p>
    </div>
    <ul>{listed.slice(0, limit).map(item => {
      const contents = <>
        <span>{item.product_name}<small>{item.code_original || 'Sin código'}{item.supplier ? ` · ${item.supplier}` : ''}</small></span>
        <strong>{boxDifference(item.expected_boxes, item.received_boxes)} faltan</strong>
      </>;
      return <li key={item.id}>{onSelect ? <button type="button" onClick={() => onSelect(item)}>{contents}</button> : <div>{contents}</div>}</li>;
    })}</ul>
    {listed.length === 0 && <p className="industrial-empty">Sin productos pendientes para esta búsqueda.</p>}
    {listed.length > limit && <button className="industrial-button industrial-secondary" onClick={() => setLimit(limit + 30)}>Mostrar 30 más</button>}
  </div>;
}

function ReceptionSummary({ shipment, stats, incidentCount, isAdmin, onStatusChanged }: {
  shipment: Shipment; stats: ShipmentStats; incidentCount: number; isAdmin?: boolean; onStatusChanged: () => void;
}) {
  const fields = [
    ['Esperadas', stats.total_expected], ['Recibidas', stats.total_received], ['Faltantes', stats.boxes_missing],
    ['Excedentes', stats.boxes_excess], ['Incidencias', incidentCount],
  ] as const;

  return <div className="industrial-summary">
    <p>{shipment.destination} · {shipment.shipment_number}</p>
    <dl>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <ShipmentReportButtons shipmentId={shipment.id} shipmentNumber={shipment.shipment_number} destination={shipment.destination}
      status={shipment.status} finalizedWithShortage={shipment.finalized_with_shortage} isAdmin={Boolean(isAdmin)}
      onStatusChanged={onStatusChanged} />
  </div>;
}
