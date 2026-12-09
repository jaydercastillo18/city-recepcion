import type { ShipmentItem, ShipmentStats } from '@/types';
import { normalizeCode } from '@/lib/search/normalize';

export function createReceptionIndex<T extends Pick<ShipmentItem, 'code_original' | 'code_normalized'>>(items: T[]) {
  const byCode = new Map<string, T[]>();
  for (const item of items) {
    const keys = new Set([normalizeCode(item.code_original), normalizeCode(item.code_normalized)]);
    for (const key of keys) {
      if (!key) continue;
      const matches = byCode.get(key);
      if (matches) matches.push(item);
      else byCode.set(key, [item]);
    }
  }
  const matchNormalized = (key: string): readonly T[] => byCode.get(key) ?? [];
  return { match: (code: string) => matchNormalized(normalizeCode(code)), matchNormalized };
}

export function findCodeMatches(items: ShipmentItem[], code: string) {
  return createReceptionIndex(items).match(code);
}

/** Use hundredths for arithmetic on supported quantities, with no loss of decimal places. */
export const boxUnits = (quantity: number) => Math.round(quantity * 100);
export const boxDifference = (a: number, b: number) => (boxUnits(a) - boxUnits(b)) / 100;

export function parseBoxQuantity(value: string) {
  const input = value.trim();
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(input)) return null;
  const quantity = Number(input.replace(',', '.'));
  return quantity <= 2147483647 ? quantity : null;
}

export function indexIncidents<T extends { shipment_item_id: string | null }>(incidents: T[]) {
  const byItem = new Map<string, T[]>();
  for (const incident of incidents) {
    if (!incident.shipment_item_id) continue;
    const matches = byItem.get(incident.shipment_item_id);
    if (matches) matches.push(incident);
    else byItem.set(incident.shipment_item_id, [incident]);
  }
  return byItem;
}

export function receptionStats(items: { expected_boxes: number; received_boxes: number; status: string }[]): ShipmentStats {
  let expected = 0, received = 0, valid = 0, missing = 0, excess = 0;
  const counts = { pending: 0, partial: 0, complete: 0, excess: 0 };
  for (const item of items) {
    const target = boxUnits(item.expected_boxes);
    const actual = boxUnits(item.received_boxes);
    expected += target;
    received += actual;
    valid += Math.min(target, actual);
    missing += Math.max(0, target - actual);
    excess += Math.max(0, actual - target);
    if (Object.hasOwn(counts, item.status)) counts[item.status as keyof typeof counts]++;
  }
  return {
    total_expected: expected / 100,
    total_received: received / 100,
    total_valid: valid / 100,
    boxes_missing: missing / 100,
    boxes_excess: excess / 100,
    total_pending: counts.pending,
    total_partial: counts.partial,
    total_complete: counts.complete,
    total_excess: counts.excess,
    item_count: items.length,
  };
}
