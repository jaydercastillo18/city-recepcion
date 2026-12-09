'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { getShipmentById, getShipmentItems } from '@/features/shipments/actions';
import type { ShipmentItem, ShipmentStatus } from '@/types';

type ItemUpdate = Partial<ShipmentItem> & { id: string };

function isOlder(candidate?: string, current?: string) {
  if (!candidate || !current) return false;
  const difference = Date.parse(candidate) - Date.parse(current);
  if (difference) return difference < 0;
  const microseconds = (value: string) => (value.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0');
  return microseconds(candidate) < microseconds(current);
}

export function useReceptionItems(shipmentId: string, initialItems: ShipmentItem[], initialStatus: ShipmentStatus, initialIncidents: number) {
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof getShipmentItems>> | null>(null);
  const [updates, setUpdates] = useState<Record<string, ItemUpdate>>({});
  const [status, setStatus] = useState<ShipmentStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);

  const updateItem = useCallback((update: ItemUpdate) => {
    setUpdates(previous => {
      const current = previous[update.id];
      if (isOlder(update.updated_at, current?.updated_at)) return previous;
      return { ...previous, [update.id]: { ...current, ...update, updated_at: update.updated_at ?? current?.updated_at } };
    });
  }, []);

  const items = useMemo(() => (snapshot?.items ?? initialItems).map(item => {
    const update = updates[item.id];
    if (!update) return item;
    if (isOlder(update.updated_at, item.updated_at)) {
      return item;
    }
    return { ...item, ...update };
  }), [initialItems, snapshot, updates]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setRefreshError(false);
    try {
      const [latest, shipment] = await Promise.all([getShipmentItems(shipmentId), getShipmentById(shipmentId)]);
      if (!shipment) throw new Error('Envío no disponible');
      setSnapshot(latest);
      setStatus(shipment.status);
    } catch {
      setRefreshError(true);
    } finally {
      setRefreshing(false);
    }
  }, [shipmentId]);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    const channel = supabase.channel(`recepcion:${shipmentId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'shipment_items', filter: `shipment_id=eq.${shipmentId}` }, ({ new: item }) => {
        const received = Number(item.received_boxes);
        if (typeof item.id === 'string' && item.received_boxes != null && Number.isFinite(received)
          && ['pending', 'partial', 'complete', 'excess'].includes(item.status)) {
          updateItem({ id: item.id, received_boxes: received, status: item.status, updated_at: item.updated_at });
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'shipments', filter: `id=eq.${shipmentId}` }, ({ new: shipment }) => {
        if (['draft', 'receiving', 'completed', 'cancelled'].includes(shipment.status)) setStatus(shipment.status);
      })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [shipmentId, updateItem]);

  return {
    items, updateItem, refresh, refreshing, refreshError,
    status: status ?? initialStatus, incidentCount: snapshot?.incidentCount ?? initialIncidents,
  };
}
