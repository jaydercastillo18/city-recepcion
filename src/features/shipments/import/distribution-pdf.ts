import type { PDFDocumentProxy } from 'pdfjs-dist';
import { normalizeHeader } from './format';
import { IMPORT_DESTINATION } from './config';
import { MAX_IMPORT_ROWS } from './parser';
import { parseBoxQuantity } from '@/lib/reception';

/** The warehouse export prints fixed cells and repeats the table without headers on later pages. */
export async function readDistributionPdf(pdf: PDFDocumentProxy, fileName: string, firstPageText: string[]) {
  const { OPS, Util } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const expectedHeader = ['DISTRIBUCION ALMACEN CENTRAL', 'PROVEEDOR MARCA', 'CODIGO', 'PRODUCTO', 'CAJAS', 'ENVIADAS'];
  if (!expectedHeader.every(label => firstPageText.some(value => normalizeHeader(value) === label))) return null;
  if (!new RegExp(`(?:^|[^A-Z0-9])${IMPORT_DESTINATION}(?:[^A-Z0-9]|$)`, 'i').test(fileName)) {
    throw new Error(`El PDF de distribución debe indicar el destino ${IMPORT_DESTINATION} en el nombre del archivo.`);
  }

  const rows = firstPageText.filter(value => /^FECHA DE ENVIO\b/.test(normalizeHeader(value))).map(value => [value]);
  if (!rows.length) throw new Error('El PDF de distribución debe indicar la fecha de envío.');
  rows.push([`DESTINO: ${IMPORT_DESTINATION}`], ['PROVEEDOR', 'CÓDIGO', 'PRODUCTO', 'CAJAS ENVIADAS']);

  let totalFound = false;
  const missingDescriptions: number[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    if (Math.abs(page.view[2] - 596) > 5 || Math.abs(page.view[3] - 843) > 5 || page.rotate !== 0) {
      throw new Error(`Página ${number}: el formato de distribución no coincide con la tabla A4.`);
    }
    const operators = await page.getOperatorList();
    if (operators.fnArray.length > 100000) throw new Error('El PDF de distribución supera el límite de operaciones permitido.');

    let matrix = [1, 0, 0, 1, 0, 0];
    const stack: number[][] = [];
    let tx = 0, ty = 0;
    const lines = new Map<number, string[]>();
    for (let i = 0; i < operators.fnArray.length; i++) {
      const args = operators.argsArray[i];
      switch (operators.fnArray[i]) {
        case OPS.save: stack.push(matrix); break;
        case OPS.restore: matrix = stack.pop() ?? matrix; break;
        case OPS.transform: matrix = Util.transform(matrix, args); break;
        case OPS.setTextMatrix: tx = args[0][4]; ty = args[0][5]; break;
        case OPS.showText: {
          // Extract original cells before PDF.js combines strings that touch across columns.
          const x = matrix[0] * tx + matrix[2] * ty + matrix[4];
          const y = matrix[1] * tx + matrix[3] * ty + matrix[5];
          const column = x >= 49 && x < 55 ? 0 : x >= 125 && x < 131 ? 1 : x >= 175 && x < 181 ? 2 : x >= 389 && x < 410 ? 3 : -1;
          if (column < 0 || (number === 1 && y >= 732)) break;
          const baseline = [...lines.keys()].find(position => Math.abs(position - y) <= 1.5) ?? y;
          const cells = lines.get(baseline) ?? ['', '', '', ''];
          cells[column] += args[0].map((glyph: { unicode?: string } | number) => typeof glyph === 'number' ? '' : glyph.unicode ?? '').join('');
          lines.set(baseline, cells);
          break;
        }
      }
    }

    let continuation: { text: string; y: number } | undefined;
    for (const [y, cells] of [...lines].sort(([a], [b]) => b - a)) {
      const [supplier, code, product, quantity] = cells.map(value => value.trim());
      if (/^NUMERO DE CAJAS SUMA AUTOMATICA$/.test(normalizeHeader(product))) {
        if (number !== pdf.numPages || continuation || parseBoxQuantity(quantity) === null) throw new Error('El PDF de distribución tiene un total ilegible o fuera de lugar.');
        rows.push(['', '', 'TOTAL', quantity]);
        totalFound = true;
        break;
      }
      if (!supplier && !code) {
        if (!product && (!quantity || parseBoxQuantity(quantity) === 0)) continue;
        if (!quantity && /^PANITOS HUNEDOS STOCK ANTIGUO$/.test(normalizeHeader(product))) continue;
        if (!quantity && product && !continuation) { continuation = { text: product, y }; continue; }
      }
      if (!supplier || (!code && !product) || parseBoxQuantity(quantity) === null
        || (continuation && continuation.y - y > 9)) {
        throw new Error(`Página ${number}: hay celdas de distribución sin identificar cerca de la línea ${Math.round(y)}.`);
      }
      let name = [continuation?.text, product].filter(Boolean).join(' ');
      if (!name) {
        missingDescriptions.push(rows.length + 1);
        if (parseBoxQuantity(quantity)! > 0) name = `Sin descripción en PDF (${code})`;
      }
      rows.push([supplier, code, name, quantity]);
      continuation = undefined;
      if (rows.length > MAX_IMPORT_ROWS + 4) throw new Error('El PDF supera 10 000 filas.');
    }
    if (continuation) throw new Error(`Página ${number}: quedó una descripción sin producto asociado.`);
    page.cleanup();
  }
  if (!totalFound) throw new Error('El PDF de distribución requiere un total general legible.');
  return { rows, missingDescriptions };
}
