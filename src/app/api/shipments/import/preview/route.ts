import type { CatalogMatch } from '@/features/catalog/catalog';
import { NextResponse } from 'next/server';
import { importErrorResponse, readImportUpload, requireImportAdmin } from '@/features/shipments/import/http';

export async function POST(request: Request) {
  try {
    const supabase = await requireImportAdmin(request);
    const { preview } = await readImportUpload(request);
    if (/\.pdf$/i.test(preview.fileName) && preview.rows.length) {
      const result = await supabase.rpc('match_reception_catalog', { p_codes: preview.rows.map(row => row.code_original) });
      if (!result.error && Array.isArray(result.data) && result.data.length === preview.rows.length) {
        const totals = { exact: 0, leadingZero: 0, ambiguous: 0, unknown: 0 };
        preview.rows.forEach((row, pos) => {
          const match = (result.data as CatalogMatch[])[pos];
          if (Object.hasOwn(totals, match)) {
            row.catalogMatch = match;
            totals[match] += row.sourceRows.length;
          }
        });
        preview.catalog = totals;
      }
    }
    // Read only: no file storage or database writes before explicit confirmation.
    return NextResponse.json({ preview }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return importErrorResponse(error); }
}
