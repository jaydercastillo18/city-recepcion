// ============================================================
// CITY RECEPCIÓN - Página /recepcion/[shipmentId]
// ============================================================
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import type { Metadata } from 'next';
import { getShipmentById, getShipmentItems } from '@/features/shipments/actions';
import { getReceptionCatalogRevision } from '@/features/catalog/actions';
import { getCurrentUser } from '@/features/auth/actions';
import ShipmentReceptionClient from '@/features/reception/components/shipment-reception-client';

interface PageProps {
  params: Promise<{ shipmentId: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { shipmentId } = await params;
  const shipment = await getShipmentById(shipmentId);
  if (!shipment) return { title: 'Envío no encontrado' };
  return {
    title: `${shipment.destination} - ${shipment.shipment_number} | City Recepción`,
    description: `Recepción del envío ${shipment.shipment_number} a ${shipment.destination}`,
  };
}

export const instant = false;

export default async function ShipmentReceptionPage({ params }: PageProps) {
  await connection();
  const { shipmentId } = await params;

  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(shipmentId)) notFound();
  const [shipment, data, authData, catalogRevision] = await Promise.all([
    getShipmentById(shipmentId),
    getShipmentItems(shipmentId),
    getCurrentUser(),
    getReceptionCatalogRevision(),
  ]);

  if (!shipment) {
    notFound();
  }

  const isAdmin = authData?.profile?.role === 'admin';

  return (
    <ShipmentReceptionClient
      shipment={shipment}
      initialItems={data.items}
      initialIncidents={data.incidentCount}
      isAdmin={isAdmin}
      userId={authData?.user.id}
      catalogRevision={catalogRevision}
    />
  );
}
