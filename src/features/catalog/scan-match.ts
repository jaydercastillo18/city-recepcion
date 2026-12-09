import type { ShipmentItem } from '@/types';
import { createReceptionIndex } from '@/lib/reception';
import { normalizeCode } from '@/lib/search/normalize';
import { literalCode, type CatalogAlias } from './catalog';

export function createShipmentScanIndex(items: ShipmentItem[], aliases: readonly CatalogAlias[] = []) {
  const direct = createReceptionIndex(items);
  const byId = new Map(items.map(item => [item.id, item]));
  const byCode = new Map<string, CatalogAlias[]>();
  for (const alias of aliases) {
    if (!byId.has(alias.item_id)) continue;
    const previous = byCode.get(alias.code);
    if (previous) previous.push(alias);
    else byCode.set(alias.code, [alias]);
  }
  return (rawCode: string) => {
    const normalized = normalizeCode(rawCode);
    const source = direct.matchNormalized(normalized);
    const projected = byCode.get(normalized) ?? [];
    const candidates = [...new Set([...source, ...projected.map(alias => byId.get(alias.item_id)!)])];
    const ambiguous = candidates.length > 1 || projected.some(alias => alias.ambiguous);
    const verifiedBox = projected.some(alias => alias.kind === 'box');
    const review = projected.some(alias => alias.kind === 'review');
    const directLabel = source.some(item => rawCode.trim() && literalCode(rawCode) === literalCode(item.code_original));
    return { normalized, candidates, ambiguous, auto: !ambiguous && !review && (verifiedBox || directLabel) };
  };
}
