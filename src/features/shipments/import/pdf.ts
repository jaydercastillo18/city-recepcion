import * as XLSX from 'xlsx';
import { readDistributionPdf } from './distribution-pdf';
import { normalizeHeader } from './format';
import { aliases, MAX_FILE_BYTES, MAX_IMPORT_ROWS, parseShipmentWorkbook } from './parser';

type TextRun = { text: string; x: number; y: number; width: number };
const maxPages = 60;
const maxRuns = 80000;

function linesFromRuns(runs: TextRun[]) {
  const lines: TextRun[][] = [];
  for (const run of runs.sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = lines.at(-1);
    if (last && Math.abs(last[0].y - run.y) <= 2) last.push(run);
    else lines.push([run]);
  }
  return lines.map(line => line.sort((a, b) => a.x - b.x));
}

function splitColumns(line: TextRun[]) {
  const columns: TextRun[] = [];
  for (const run of line) {
    const last = columns.at(-1);
    if (last && run.x - (last.x + last.width) < 12) {
      last.text += ' ' + run.text;
      last.width = run.x + run.width - last.x;
    } else columns.push({ ...run });
  }
  return columns;
}

/** Text PDFs with aligned columns and a repeated, explicit table header. */
export async function parseShipmentPdf(bytes: Uint8Array, fileName: string) {
  if (!bytes.length || bytes.length > MAX_FILE_BYTES || fileName.length > 255
    || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') {
    throw new Error('Selecciona un PDF válido de hasta 5 MB.');
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: bytes.slice(), stopAtErrors: true, verbosity: 0, useSystemFonts: false,
    disableFontFace: true, enableXfa: false, useWasm: false, maxImageSize: 1_000_000,
  });
  const rows: string[][] = [];
  const metadata: string[][] = [];
  let header: string[] | null = null;
  let runsSeen = 0;
  let foundTotal = false;
  try {
    const pdf = await task.promise;
    if (!pdf.numPages || pdf.numPages > maxPages) throw new Error('El PDF debe tener entre 1 y 60 páginas.');
    const firstPage = await pdf.getPage(1);
    const firstContent = await firstPage.getTextContent();
    const firstLines = linesFromRuns(firstContent.items.flatMap(item => 'str' in item && item.str.trim()
      ? [{ text: item.str.trim(), x: item.transform[4], y: item.transform[5], width: item.width }]
      : []));
    const distribution = await readDistributionPdf(pdf, fileName, [...firstLines.map(line => line.map(run => run.text).join(' ')),
      ...firstLines.flatMap(line => line.map(run => run.text)).filter(value => !/^FECHA DE ENVIO/.test(normalizeHeader(value)))]);
    if (distribution) {
      const preview = parseRows(distribution.rows, bytes, fileName);
      const sentWithoutDescription = preview.rows.filter(row => row.expected_boxes > 0 &&
        row.sourceRows.some(source => distribution.missingDescriptions.includes(source)));
      if (sentWithoutDescription.length) preview.warnings.push({
        code: 'missing_pdf_description', message: 'El PDF tiene líneas enviadas sin descripción. Se conserva el código original.',
        count: sentWithoutDescription.length, rows: sentWithoutDescription.flatMap(row => row.sourceRows).slice(0, 30),
      });
      return preview;
    }
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      runsSeen += content.items.length;
      if (runsSeen > maxRuns) throw new Error('El PDF supera el límite de texto permitido.');
      const runs = content.items.flatMap(item => 'str' in item && item.str.trim()
        ? [{ text: item.str.trim(), x: item.transform[4], y: item.transform[5], width: item.width }]
        : []);
      let columns: TextRun[] | null = null;
      for (const line of linesFromRuns(runs)) {
        const segments = splitColumns(line);
        const names = segments.map(segment => normalizeHeader(segment.text));
        const headerFields = Object.entries(aliases).filter(([, values]) => names.some(name => values.includes(name)));
        if (headerFields.length >= 3 && ['code_original', 'product_name', 'expected_boxes'].every(field => headerFields.some(([key]) => key === field))) {
          if (header && JSON.stringify(header) !== JSON.stringify(names)) throw new Error('Las columnas del PDF cambian entre páginas.');
          if (headerFields.some(([, values]) => names.filter(name => values.includes(name)).length !== 1)) {
            throw new Error('El PDF tiene columnas repetidas o ambiguas.');
          }
          header = names;
          columns = segments;
          continue;
        }
        const joined = line.map(run => run.text).join(' ');
        if (/^(?:P[ÁA]GINA\s+)?\d+\s*(?:\/|DE)\s*\d+$/i.test(joined)) continue;
        if (/^(?:FECHA(?: DE ENV[ÍI]O)?|DESTINO|SUCURSAL)(?:\s|:)/i.test(joined)) {
          if (columns) throw new Error('El PDF contiene metadatos dentro del detalle.');
          metadata.push([joined]);
          continue;
        }
        if (!columns) continue;
        const values = columns.map(() => '');
        for (const run of line) {
          const column = columns.findLastIndex(marker => run.x >= marker.x - 7);
          if (column < 0 || (columns[column + 1] && run.x + run.width > columns[column + 1].x + 2)) {
            throw new Error('El PDF contiene texto fuera de las columnas. Revisa el formato.');
          }
          values[column] = [values[column], run.text].filter(Boolean).join(' ');
        }
        const amountIndex = header!.findIndex(name => aliases.expected_boxes.includes(name));
        const productIndex = header!.findIndex(name => aliases.product_name.includes(name));
        const label = normalizeHeader(values.filter((_, i) => i !== amountIndex).join(' '));
        if (/^TOTAL(?: CAJAS| GENERAL| CAJAS ENVIADAS)?$/.test(label)) {
          if (foundTotal) throw new Error('El PDF contiene más de un total general.');
          foundTotal = true;
          const total = columns.map(() => '');
          total[productIndex] = label;
          total[amountIndex] = values[amountIndex] || 'inválido';
          rows.push(total);
        } else {
          if (foundTotal) throw new Error('El PDF contiene registros después del total.');
          const codeIndex = header!.findIndex(name => aliases.code_original.includes(name));
          const supplierIndex = header!.findIndex(name => aliases.supplier.includes(name));
          if (!values[amountIndex] && (!values[productIndex] || !values[codeIndex] || (supplierIndex >= 0 && !values[supplierIndex]))) {
            throw new Error('El PDF contiene una fila incompleta o una descripción partida en varias líneas.');
          }
          // A blank amount is accepted only on fully identified rows in this layout.
          values[amountIndex] ||= '0';
          rows.push(values);
        }
        if (rows.length > MAX_IMPORT_ROWS + 1) throw new Error('El PDF supera 10 000 filas.');
      }
      if (!columns) throw new Error(`Página ${number}: no se encontró la tabla con texto seleccionable.`);
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }

  if (!header || !rows.length || metadata.length >= 79) throw new Error('No se encontró una tabla PDF importable.');
  return parseRows([...metadata, header, ...rows], bytes, fileName);
}

function parseRows(rows: string[][], bytes: Uint8Array, fileName: string) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'PDF');
  return parseShipmentWorkbook(workbook, bytes, fileName, 'PDF');
}
