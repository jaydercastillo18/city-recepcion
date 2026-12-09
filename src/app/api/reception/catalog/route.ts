import { NextResponse } from 'next/server';
import { parseCatalog } from '@/features/catalog/catalog';
import { importErrorResponse, ImportHttpError, readImportForm, requireImportAdmin } from '@/features/shipments/import/http';
import { MAX_FILE_BYTES } from '@/features/shipments/import/parser';

export async function POST(request: Request) {
  try {
    const supabase = await requireImportAdmin(request);
    const file = (await readImportForm(request)).get('file');
    if (!(file instanceof File) || !/\.json$/i.test(file.name) || file.size > MAX_FILE_BYTES || file.size === 0) {
      throw new ImportHttpError('Selecciona un catálogo JSON de hasta 5 MB.');
    }
    let source: unknown;
    try { source = JSON.parse(await file.text()); }
    catch { throw new ImportHttpError('El catálogo no contiene JSON válido.'); }

    const products = parseCatalog(source);
    const { data, error } = await supabase.rpc('replace_reception_catalog', { p_products: products }).retry(false);
    if (error || data !== products.length) throw new ImportHttpError('No se pudo confirmar la carga del catálogo.', 503);
    return NextResponse.json({ products: data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return importErrorResponse(error); }
}
