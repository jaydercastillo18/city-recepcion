// ============================================================
// CITY RECEPCIÓN - Modo Recepción Rápida (/recepcion/[shipmentId]/rapida)
// ============================================================
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import type { Metadata } from 'next';
import { getShipmentById, getShipmentItems } from '@/features/shipments/actions';
import { getCurrentUser } from '@/features/auth/actions';
import QuickReceptionClient from '@/features/reception/components/quick-reception-client';

interface PageProps {
  params: Promise<{ shipmentId: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { shipmentId } = await params;
  const shipment = await getShipmentById(shipmentId);
  if (!shipment) return { title: 'Envío no encontrado' };
  return {
    title: `Recepción Rápida: ${shipment.destination} - #${shipment.shipment_number} | City Recepción`,
    description: `Modo de recepción rápida para el envío ${shipment.shipment_number}`,
  };
}

export const instant = false;

export default async function RecepcionRapidaPage({ params }: PageProps) {
  await connection();
  const { shipmentId } = await params;

  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(shipmentId)) notFound();
  const [shipment, data, authData] = await Promise.all([
    getShipmentById(shipmentId),
    getShipmentItems(shipmentId),
    getCurrentUser(),
  ]);

  if (!shipment) {
    notFound();
  }

  const isAdmin = authData?.profile?.role === 'admin';

  return (
    <QuickReceptionClient
      shipment={shipment}
      initialItems={data.items}
      initialIncidents={data.incidentCount}
      isAdmin={isAdmin}
    />
  );
}
