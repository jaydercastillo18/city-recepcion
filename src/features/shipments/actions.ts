'use server';
// ============================================================
// CITY RECEPCIÓN - Server Actions para Envíos
// ============================================================
import { cache } from 'react';
import { indexIncidents, receptionStats } from '@/lib/reception';
import { createClient } from '@/lib/supabase/server';
import { readAllRows } from '@/lib/supabase/read-all-rows';
import { revalidatePath } from 'next/cache';
import type { Shipment, ShipmentStatus, CreateShipmentInput, ShipmentItem, ShipmentWithQuantities } from '@/types';

/**
 * Obtiene todos los envíos activos (receiving) para la pantalla de recepción.
 */
export async function getActiveShipments(): Promise<ShipmentWithQuantities[] | null> {
  const supabase = await createClient();
  const { data, error } = await readAllRows((from, to) => supabase
    .from('shipments')
    .select(shipmentColumns)
    .in('status', ['receiving', 'draft'])
    .order('status', { ascending: false }).order('shipment_date', { ascending: false }).order('id').range(from, to));
  if (error) return null;
  return withQuantities(supabase, (data ?? []) as Shipment[]);
}

const shipmentColumns = 'id, shipment_number, destination, shipment_date, status, total_expected_boxes, total_received_boxes, created_by, created_at, updated_at, source_file_name, finalized_with_shortage, missing_boxes_at_finalization';
const itemColumns = 'id, shipment_id, supplier, code_original, code_normalized, product_name, expected_boxes, received_boxes, status, created_at, updated_at';

async function withQuantities(supabase: Awaited<ReturnType<typeof createClient>>, shipments: Shipment[]) {
  const batches = [];
  for (let index = 0; index < shipments.length; index += 100) {
    batches.push(supabase.rpc('shipment_quantities', { p_ids: shipments.slice(index, index + 100).map(s => s.id) }));
  }
  const metrics = await Promise.all(batches);
  if (metrics.some(result => result.error)) return null;
  const byId = new Map(metrics.flatMap(result => result.data ?? []).map(row => [row.shipment_id, row]));
  return shipments.map(shipment => {
    const counts = byId.get(shipment.id);
    return { ...shipment, valid_boxes: counts?.valid_boxes ?? 0, missing_boxes: counts?.missing_boxes ?? 0, excess_boxes: counts?.excess_boxes ?? 0 };
  });
}

const readShipmentById = cache(async (id: string): Promise<Shipment | null> => {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.from('shipments').select(shipmentColumns).eq('id', id).maybeSingle();
  if (error) throw new Error('No se pudo consultar el envío.');
  return data as Shipment | null;
});

export async function getShipmentById(id: string) {
  return readShipmentById(id);
}

export async function getShipmentItems(shipmentId: string) {
  const supabase = await createClient();
  const [items, incidents] = await Promise.all([
    readAllRows((from, to) => supabase.from('shipment_items').select(itemColumns)
      .eq('shipment_id', shipmentId).order('code_original').order('id').range(from, to)),
    readAllRows((from, to) => supabase.from('incidents').select('shipment_item_id, description')
      .eq('shipment_id', shipmentId).order('created_at').order('id').range(from, to)),
  ]);
  if (items.error) throw new Error('No se pudieron cargar todos los productos del envío.');
  if (incidents.error) throw new Error('No se pudieron cargar las observaciones del envío.');
  const observations = indexIncidents(incidents.data ?? []);
  return {
    items: ((items.data ?? []) as ShipmentItem[]).map(item => ({
      ...item, observations: observations.get(item.id)?.map(incident => incident.description) ?? [],
    })),
    incidentCount: incidents.data?.length ?? 0,
  };
}

/**
 * Crea un nuevo envío (solo admin).
 */
export async function createShipment(input: CreateShipmentInput): Promise<{ error?: string }> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: 'No autenticado' };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from('shipments') as any).insert({
    ...input,
    created_by: user.id,
  });

  if (error) {
    return { error: error.message };
  }

  revalidatePath('/admin/envios');
  revalidatePath('/recepcion');
  return {};
}

/**
 * Actualiza el estado de un envío (solo admin).
 */
export async function updateShipmentStatus(
  shipmentId: string,
  status: ShipmentStatus
): Promise<{ error?: string }> {
  if (status === 'completed') {
    const result = await finalizeShipmentAction(shipmentId);
    return result.success ? {} : { error: result.error };
  }
  const supabase = await createClient();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from('shipments') as any)
    .update({ status: status as string })
    .eq('id', shipmentId);

  if (error) {
    return { error: error.message };
  }

  revalidatePath('/recepcion');
  revalidatePath(`/recepcion/${shipmentId}`);
  revalidatePath('/admin/envios');
  return {};
}

export async function getShipmentHistory(filters: { page: number; query: string; status: string; date: string; destination: string }) {
  const supabase = await createClient();
  const [history, active] = await Promise.all([
    supabase.rpc('shipment_history_page', {
      p_page: filters.page, p_query: filters.query, p_status: filters.status,
      p_date: filters.date || undefined, p_destination: filters.destination,
    }),
    supabase.from('shipments').select(shipmentColumns).eq('status', 'receiving')
      .order('shipment_date', { ascending: false }).order('created_at', { ascending: false }).order('id').limit(1),
  ]);
  const featured = active.error ? null : await withQuantities(supabase, (active.data ?? []) as Shipment[]);
  const page = history.error ? null : history.data as unknown as {
    shipments: ShipmentWithQuantities[];
    count: number;
    stats: { totalExpected: number; totalReceived: number; receiving: number; completed: number; total: number };
  };
  return { page, featured };
}

export interface FinalizeSummary {
  expectedBoxes: number;
  receivedBoxes: number;
  missingBoxes: number;
  extraBoxes: number;
  pendingCount: number;
  partialCount: number;
  completeCount: number;
  excessCount: number;
  incidentsCount: number;
  itemsCount: number;
  canFinalize: boolean;
}

/**
 * Obtiene el resumen para validación previa al cierre de recepción.
 */
export async function getShipmentFinalizeSummary(
  shipmentId: string
): Promise<{ summary?: FinalizeSummary; error?: string }> {
  const supabase = await createClient();

  const [itemsRes, incidentsRes] = await Promise.all([
    readAllRows((from, to) => supabase
      .from('shipment_items')
      .select('expected_boxes, received_boxes, status')
      .eq('shipment_id', shipmentId).order('id').range(from, to)),
    supabase
      .from('incidents')
      .select('id', { count: 'exact', head: true })
      .eq('shipment_id', shipmentId),
  ]);

  if (itemsRes.error || !itemsRes.data || incidentsRes.error) {
    return { error: 'Error al consultar productos del envío' };
  }

  const totals = receptionStats(itemsRes.data);
  const canFinalize = totals.item_count > 0;

  return {
    summary: {
      expectedBoxes: totals.total_expected,
      receivedBoxes: totals.total_received,
      missingBoxes: totals.boxes_missing,
      extraBoxes: totals.boxes_excess,
      pendingCount: totals.total_pending,
      partialCount: totals.total_partial,
      completeCount: totals.total_complete,
      excessCount: totals.total_excess,
      incidentsCount: incidentsRes.count ?? 0,
      itemsCount: totals.item_count,
      canFinalize,
    },
  };
}

/**
 * Cierre admin atómico, con aceptación expresa si hay faltantes.
 */
export async function finalizeShipmentAction(
  shipmentId: string,
  confirmShortage = false,
  notes = ''
): Promise<{ success: boolean; error?: string }> {
  const supabase = await createClient();

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { success: false, error: 'No autenticado.' };
  }

  // Verificar perfil admin
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single() as { data: { role: string } | null };

  if (profile?.role !== 'admin') {
    return { success: false, error: 'Solo los administradores pueden finalizar la recepción.' };
  }

  if (typeof notes !== 'string' || notes.length > 2000 || typeof confirmShortage !== 'boolean') {
    return { success: false, error: 'Revisa la confirmación y el motivo del cierre (máximo 2000 caracteres).' };
  }
  const { error } = await supabase.rpc('finalize_shipment_admin', {
    p_shipment_id: shipmentId, p_confirm_shortage: confirmShortage, p_notes: notes.trim() || null,
  });
  if (error) return { success: false, error: error.code === 'PGRST202' || error.code === '42883'
    ? 'Aplica la nueva migración de cierre y eliminación en Supabase para habilitar esta acción.' : error.message };

  revalidatePath('/recepcion');
  revalidatePath(`/recepcion/${shipmentId}`);
  revalidatePath('/admin/envios');
  revalidatePath('/admin');

  return { success: true };
}
