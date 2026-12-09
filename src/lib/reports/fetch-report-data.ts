// ============================================================
// CITY RECEPCIÓN - Consulta consolidada y segura para reportes
// Carga eficiente en paralelo con validación de sesión
// ============================================================
import { createClient } from '@/lib/supabase/server';
import { readAllRows } from '@/lib/supabase/read-all-rows';
import type { Shipment, ShipmentItem, Incident } from '@/types';
import type { ReportData } from './pdf-generator';
import { receptionStats } from '@/lib/reception';
import { reportDate } from './report-rows';

export type FetchReportResult =
  | { success: true; data: ReportData }
  | { success: false; error: string; status: number };

export async function fetchReportData(shipmentId: string): Promise<FetchReportResult> {
  const supabase = await createClient();

  // 1. Validar autenticación
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      success: false,
      error: 'No autorizado. Se requiere una sesión activa para acceder a los reportes.',
      status: 401,
    };
  }

  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(shipmentId)) {
    return { success: false, error: 'Envío no encontrado.', status: 404 };
  }

  const [shipmentRes, itemsRes, incidentsRes, profileRes] = await Promise.all([
    supabase.from('shipments').select('id, shipment_number, destination, shipment_date, status, total_expected_boxes, total_received_boxes, finalized_at, finalized_by, finalized_by_name, finalized_with_shortage, finalization_notes, missing_boxes_at_finalization')
      .eq('id', shipmentId).maybeSingle(),
    readAllRows((from, to) => supabase.from('shipment_items')
      .select('id, supplier, code_original, product_name, expected_boxes, received_boxes, status')
      .eq('shipment_id', shipmentId).order('code_original').order('id').range(from, to)),
    readAllRows((from, to) => supabase.from('incidents')
      .select('id, shipment_id, shipment_item_id, description, type, created_at, resolved_at')
      .eq('shipment_id', shipmentId).order('created_at').order('id').range(from, to)),
    supabase.from('profiles').select('full_name, role').eq('id', user.id).single(),
  ]);

  if (shipmentRes.error || itemsRes.error || incidentsRes.error || profileRes.error) {
    return { success: false, error: 'No se pudo cargar el detalle completo del reporte.', status: 500 };
  }
  if (profileRes.data?.role !== 'admin' && profileRes.data?.role !== 'warehouse') {
    return { success: false, error: 'No tienes acceso a los reportes de recepción.', status: 403 };
  }
  if (!shipmentRes.data) return { success: false, error: 'Envío no encontrado.', status: 404 };

  const shipment = shipmentRes.data as Shipment;
  const items = (itemsRes.data ?? []) as ShipmentItem[];
  const incidents = (incidentsRes.data ?? []) as Incident[];
  const generatedAt = reportDate(new Date().toISOString());
  const responsible = profileRes.data?.full_name || user.email || user.id;

  return {
    success: true,
    data: {
      shipment,
      items,
      stats: receptionStats(items),
      incidents,
      generatedAt,
      responsible,
    },
  };
}
