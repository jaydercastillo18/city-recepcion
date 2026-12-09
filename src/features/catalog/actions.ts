'use server';

import { createClient } from '@/lib/supabase/server';
import type { CatalogProjection } from './catalog';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export async function getReceptionCatalogRevision() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('reception_catalog_revision');
  return error ? null : data;
}

export async function getReceptionCatalog(shipmentId: string): Promise<CatalogProjection | null> {
  if (typeof shipmentId !== 'string' || !uuid.test(shipmentId)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('reception_catalog_projection', { p_shipment_id: shipmentId });
  return error ? null : data as CatalogProjection;
}

export async function verifyReceptionCode(shipmentId: string, itemId: string, code: string, isBox: boolean) {
  if (![shipmentId, itemId].every(value => typeof value === 'string' && uuid.test(value))
    || typeof code !== 'string' || !code.trim() || code.length > 160 || typeof isBox !== 'boolean') {
    return { error: 'Revisa el producto y el código a vincular.' };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc('verify_reception_code', {
    p_shipment_id: shipmentId, p_item_id: itemId, p_code: code, p_is_box: isBox,
  }).retry(false);
  return error ? { error: error.code === '23505' || error.code === '42501' || error.code === '22023'
    ? error.message : 'No se pudo confirmar la asociación. Puedes comprobarla volviendo a enviar los mismos datos.' } : {};
}
