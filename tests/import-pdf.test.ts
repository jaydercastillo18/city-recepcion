import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { parseShipmentPdf } from '../src/features/shipments/import/pdf';

// Invented labels and quantities. This is not the unavailable 08/12/2026 manifest.
function syntheticPdf(total = '2,5', scannedPage = false) {
  const doc = new jsPDF({ unit: 'pt' });
  doc.setFontSize(10);
  doc.text('FECHA: 17/11/2026', 40, 25);
  doc.text('DESTINO: ALMACÉN DE PRUEBAS', 40, 40);
  function row(cells: string[], y: number) {
    cells.forEach((cell, i) => { if (cell) doc.text(cell, [40, 150, 250, 450][i], y); });
  }
  const headers = ['PROVEEDOR', 'CÓDIGO', 'PRODUCTO', 'CAJAS ENVIADAS'];
  row(headers, 65);
  row(['Marca A', '000-12/A', 'Producto sintético A', '0,5'], 82);
  row(['Marca B', '000-12/A', 'Producto sintético B', '2'], 99);
  doc.addPage();
  if (!scannedPage) {
    row(headers, 65);
    row(['Marca C', '00120', 'Producto sintético C', ''], 82);
    row(['', '', 'TOTAL', total], 99);
  }
  return new Uint8Array(doc.output('arraybuffer'));
}

test('PDF con texto y varias páginas conserva códigos, metadatos, medias cajas y advertencias', async () => {
  const preview = await parseShipmentPdf(syntheticPdf(), 'sintetico.pdf');
  assert.deepEqual(preview.errors, []);
  assert.equal(preview.detectedDestination, 'ALMACÉN DE PRUEBAS');
  assert.equal(preview.detectedDate, '2026-11-17');
  assert.equal(preview.rowsDetected, 3);
  assert.equal(preview.totalBoxes, 2.5);
  assert.equal(preview.productCount, 2);
  assert.deepEqual(preview.items.map(item => [item.code_original, item.expected_boxes]), [['000-12/A', 0.5], ['000-12/A', 2]]);
  assert.ok(preview.warnings.some(warning => warning.code === 'duplicate_code'));
});

test('PDF sin texto, malformado o con total incorrecto se rechaza', async () => {
  const badTotal = await parseShipmentPdf(syntheticPdf('8'), 'sintetico.pdf');
  assert.match(badTotal.errors.join(' '), /declara 8 cajas/);
  await assert.rejects(parseShipmentPdf(syntheticPdf('2,5', true), 'sintetico.pdf'), /Página 2/);
  await assert.rejects(parseShipmentPdf(Buffer.from('fake'), 'sintetico.pdf'), /PDF válido/);
});
