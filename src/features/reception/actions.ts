'use server';
// ============================================================
// CITY RECEPCIÓN - Server Actions para Recepción
// ============================================================
import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import type { RegisterBoxReceptionResult, ShipmentStats, ReceptionCommand, IncidentType } from '@/types';

/**
 * Llama al RPC transaccional endurecido para registrar cajas recibidas.
 * La lógica de bloqueo FOR UPDATE y auditoría ocurre completamente en la BD.
 */
export async function registerBoxReception(command: ReceptionCommand): Promise<RegisterBoxReceptionResult> {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (!command || ![command.itemId, command.shipmentId, command.requestId].every(value => typeof value === 'string' && uuid.test(value))
    || !['receive', 'receive_all', 'undo', 'correction', 'reset'].includes(command.action)
    || !Number.isFinite(command.quantity) || Math.abs(command.quantity) > 2147483647
    || (command.notes != null && (typeof command.notes !== 'string' || command.notes.length > 2000))
    || (command.action === 'undo' && (typeof command.reversesEventId !== 'string' || !uuid.test(command.reversesEventId)))
    || (command.expectedReceived != null && !Number.isFinite(command.expectedReceived))) {
    return { success: false, error: 'Datos de recepción inválidos.' };
  }

  const supabase = await createClient();
  const { data, error, status } = await supabase.rpc('register_box_reception_v2', {
    p_shipment_item_id: command.itemId,
    p_shipment_id: command.shipmentId,
    p_request_id: command.requestId,
    p_action: command.action,
    p_quantity: command.quantity,
    p_notes: command.notes ?? null,
    p_allow_excess: command.allowExcess === true,
    p_expected_received: command.expectedReceived,
    p_reverses_event_id: command.reversesEventId,
  }).retry(false);

  if (error || !data || typeof data !== 'object' || !('success' in data)) {
    const uncertain = !error || status === 0 || status >= 500;
    return { success: false, uncertain, error: uncertain
      ? 'Se perdió la confirmación del servidor. Resuelve el movimiento pendiente.'
      : 'El servidor rechazó el movimiento. Verifica tu sesión y los datos del envío.' };
  }

  return data as unknown as RegisterBoxReceptionResult;
}

/**
 * Registra una incidencia formal en la tabla public.incidents.
 */
export async function createIncidentAction(input: {
  shipmentId: string;
  shipmentItemId?: string;
  type: IncidentType;
  description: string;
}): Promise<{ success: boolean; error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: 'No autenticado' };
  }

  if (!input || typeof input.description !== 'string' || !['missing', 'extra', 'damaged', 'wrong_product', 'other'].includes(input.type)) {
    return { success: false, error: 'Incidencia inválida.' };
  }
  const description = input.description.trim();
  if (!description || description.length > 2000) {
    return { success: false, error: 'Escribe una observación de 1 a 2000 caracteres.' };
  }
  if (input.shipmentItemId) {
    const { data: item, error } = await supabase.from('shipment_items').select('id')
      .eq('id', input.shipmentItemId).eq('shipment_id', input.shipmentId).single();
    if (error || !item) return { success: false, error: 'Producto no encontrado en este envío.' };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from('incidents') as any).insert({
    shipment_id: input.shipmentId,
    shipment_item_id: input.shipmentItemId ?? null,
    user_id: user.id,
    type: input.type,
    description,
  });

  if (error) {
    return { success: false, error: error.message };
  }

  revalidatePath(`/recepcion/${input.shipmentId}`);
  return { success: true };
}

/**
 * Obtiene estadísticas calculadas en BD para el dashboard de un envío.
 */
export async function getShipmentStats(shipmentId: string): Promise<ShipmentStats | null> {
  const supabase = await createClient();

  const { data, error } = await supabase.rpc('get_shipment_stats', {
    p_shipment_id: shipmentId,
  });

  if (error) {
    console.error('[getShipmentStats]', error);
    return null;
  }

  return data as unknown as ShipmentStats;
}
