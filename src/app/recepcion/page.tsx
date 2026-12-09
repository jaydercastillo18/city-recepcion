import type { Viewport } from 'next';
import { connection } from 'next/server';
import Link from 'next/link';
import { ChevronRight, Package, ScanLine } from 'lucide-react';
import { getCurrentUser, logoutAction } from '@/features/auth/actions';
import { getActiveShipments } from '@/features/shipments/actions';
import { IndustrialHeader, IndustrialNav } from '@/features/reception/components/industrial-frame';
import { calcProgress, formatDate, formatPercent } from '@/lib/utils';

export const instant = false;
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#0b1017' };

export default async function RecepcionPage() {
  await connection();
  const [shipments, auth] = await Promise.all([getActiveShipments(), getCurrentUser()]);
  const active = shipments?.find(shipment => shipment.status === 'receiving');
  const current = active ? `/recepcion/${active.id}/rapida` : undefined;
  const others = shipments?.filter(shipment => shipment.id !== active?.id) ?? [];

  return <main className="industrial-shell">
    <IndustrialHeader title="Recepción" subtitle="Almacén" />

    <div className="industrial-main warehouse-home">
      {!shipments && <p className="scan-notice" role="alert">No se pudieron consultar las remesas. Vuelve a cargar la página.</p>}
      {active ? <section className="warehouse-current" aria-label="Remesa en recepción">
        <div className="warehouse-current-state"><span /> En recepción</div>
        <h2>{active.destination}</h2>
        <p>{active.shipment_number} · {formatDate(active.shipment_date)}</p>
        <div className="warehouse-home-progress">
          <span><strong>{active.valid_boxes}</strong> de {active.total_expected_boxes} cajas</span>
          <span>{active.missing_boxes} pendientes</span>
        </div>
        <progress aria-label="Progreso de la remesa" value={calcProgress(active.valid_boxes, active.total_expected_boxes)} max={100} />
        <Link className="industrial-button" href={current!} prefetch={false}><ScanLine size={21} aria-hidden="true" /> Abrir escáner <ChevronRight size={19} aria-hidden="true" /></Link>
      </section> : shipments && <p className="industrial-empty"><Package size={27} aria-hidden="true" /> No hay remesas en recepción.</p>}

      {others.length > 0 && <section className="warehouse-other">
        <h2>Otras remesas</h2>
        <ul>{others.map(shipment => <li key={shipment.id}>
          <Link href={`/recepcion/${shipment.id}${shipment.status === 'receiving' ? '/rapida' : ''}`} prefetch={false}>
            <span>{shipment.destination}<small>{shipment.shipment_number} · {formatDate(shipment.shipment_date)}</small></span>
            <span>{shipment.status === 'receiving' ? formatPercent(calcProgress(shipment.valid_boxes, shipment.total_expected_boxes)) : 'Borrador'}</span>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        </li>)}</ul>
      </section>}

      <details className="warehouse-account" id="opciones">
        <summary>Cuenta y administración</summary>
        {auth?.profile?.role === 'admin' && <Link className="industrial-button industrial-secondary" href="/admin/envios">Administrar envíos</Link>}
        <form action={logoutAction}><button className="industrial-button industrial-secondary">Cerrar sesión</button></form>
      </details>
    </div>
    <IndustrialNav current="home" scan={current} products={current ? current + '?panel=products' : undefined} more={current ? current + '?panel=more' : '#opciones'} />
  </main>;
}
