export type CatalogProduct = { id: string; name: string; codes: string[]; barcode: string };
export type CatalogMatch = 'exact' | 'leadingZero' | 'ambiguous' | 'unknown';
export type CatalogAlias = { code: string; item_id: string; kind: 'catalog' | 'review' | 'box'; ambiguous: boolean };
export type CatalogProjection = { revision: string | null; aliases: CatalogAlias[] };

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const fields = (value: unknown, keys: string[]): value is Record<string, unknown> => object(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const string = (value: unknown, limit: number, required = false): value is string =>
  typeof value === 'string' && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value) && (!required || Boolean(value.trim()));
const nameText = (value: unknown): value is string => typeof value === 'string' && string(value.replace(/[\t\r\n]+/g, ' '), 500, true);
const integer = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0;

export const literalCode = (code: string) => code.trim().toUpperCase();
export const zeroKey = (code: string) => /^\d+$/.test(code) ? code.replace(/^0+(?=\d)/, '') : '';

/** Validate the complete warehouse export. Persist only the attributes needed for reception. */
export function parseCatalog(value: unknown): CatalogProduct[] {
  if (!fields(value, ['meta', 'products']) || !fields(value.meta, ['source', 'products', 'withPrice', 'withBarcode'])
    || !Array.isArray(value.products) || !value.products.length || value.products.length > 20000
    || !string(value.meta.source, 500, true) || value.meta.products !== value.products.length
    || !integer(value.meta.withPrice) || !integer(value.meta.withBarcode)) {
    throw new Error('La estructura o el total declarado del catálogo es inválido.');
  }

  const ids = new Set<string>();
  let priced = 0, barcoded = 0;
  const products = value.products.map((row: unknown, index): CatalogProduct => {
    if (!fields(row, ['id', 'name', 'codes', 'barcode', 'brand', 'category', 'prices'])
      || !string(row.id, 100, true) || row.id !== row.id.trim() || ids.has(row.id)
      || !nameText(row.name) || !string(row.brand, 200) || !string(row.category, 200)
      || !string(row.barcode, 160) || (row.barcode !== '' && !row.barcode.trim())
      || !Array.isArray(row.codes) || row.codes.length > 100 || !row.codes.every(code => string(code, 160, true))
      || !Array.isArray(row.prices) || row.prices.length > 20 || !row.prices.every(price =>
        fields(price, ['amount', 'currency', 'unit', 'description'])
        && typeof price.amount === 'number' && Number.isFinite(price.amount) && price.amount >= 0
        && string(price.currency, 20, true) && string(price.unit, 100) && string(price.description, 1000))) {
      throw new Error(`Producto ${index + 1}: estructura, código o identificador inválido.`);
    }
    ids.add(row.id);
    if (row.prices.length) priced++;
    if (row.barcode.trim()) barcoded++;
    return { id: row.id, name: row.name.replace(/\s+/g, ' ').trim(), codes: [...new Set(row.codes.map(literalCode))], barcode: literalCode(row.barcode) };
  });
  if (priced !== value.meta.withPrice || barcoded !== value.meta.withBarcode) {
    throw new Error('Los totales de códigos de barras o precios no coinciden con los metadatos.');
  }
  return products;
}
