import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { parseCatalog, type CatalogProduct, type CatalogProjection } from '../src/features/catalog/catalog';
import { createShipmentScanIndex } from '../src/features/catalog/scan-match';
import type { ShipmentItem } from '../src/types';

function source() {
  return {
    meta: { source: 'Prueba', products: 1, withPrice: 1, withBarcode: 1 },
    products: [{ id: 'A', name: 'Producto\nA', brand: 'Marca', category: 'Hogar',
      codes: ['0001', 'MODELO-A'], barcode: '00001234',
      prices: [{ amount: 25, unit: 'unidad', description: 'Precio interno', currency: 'PEN' }] }],
  };
}

test('valida toda la estructura, preserva ceros y elimina precios del resultado', () => {
  assert.deepEqual(parseCatalog(source()), [{ id: 'A', name: 'Producto A', codes: ['0001', 'MODELO-A'], barcode: '00001234' }]);
  assert.throws(() => parseCatalog({ ...source(), meta: { ...source().meta, products: 2 } }), /total declarado/);
  assert.throws(() => parseCatalog({ ...source(), products: [{ ...source().products[0], codes: [1] }] }), /identificador inválido/);
  assert.throws(() => parseCatalog({ ...source(), products: [{ ...source().products[0], barcode: 1234 }] }), /identificador inválido/);
  assert.throws(() => parseCatalog({ ...source(), products: [{ ...source().products[0], prices: [{ amount: 5 }] }] }), /identificador inválido/);
});

const db = new PGlite({ extensions: { pg_trgm } });
const admin = randomUUID();
const warehouse = randomUUID();

before(async () => {
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth, public TO authenticated, anon;
    GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, anon;`);
  for (const file of ['20261006000001_initial_schema', '20261006000002_rls_policies', '20261006000003_functions_rpc',
    '20261008190344_import_shipments_excel', '20261008203448_shipment_admin_finalize_delete', '20261209000001_recepcion_v2']) {
    await db.exec(readFileSync(`supabase/migrations/${file}.sql`, 'utf8'));
  }
  await db.exec('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;');
  await db.exec(readFileSync('supabase/migrations/20261209000002_catalogo_recepcion_privado.sql','utf8'));
  await db.query("INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ($1,'admin@local.invalid','{}'), ($2,'worker@local.invalid','{}')", [admin,warehouse]);
  await db.query("UPDATE profiles SET role='admin' WHERE id=$1", [admin]);
});
after(async () => { await db.close(); });

async function asUser(id: string) {
  await db.exec('SET ROLE authenticated');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id]);
}

const products: CatalogProduct[] = [
  ...parseCatalog(source()),
  { id: 'B', name: 'Producto B', codes: ['0002', 'MODELO-COMPARTIDO'], barcode: '00000025' },
  { id: 'C', name: 'Producto C', codes: ['MODELO-COMPARTIDO', '099'], barcode: '00000999' },
  { id: 'D', name: 'Producto D', codes: ['DIRECTO-UNIDAD'], barcode: 'DIRECTO-UNIDAD' },
];

async function shipment(codes: string[]) {
  const { rows } = await db.query<{ id: string }>(`INSERT INTO shipments(shipment_number,destination,shipment_date,status)
    VALUES($1,'LAB','2026-12-08','receiving') RETURNING id`, [randomUUID()]);
  for (const code of codes) {
    await db.query(`INSERT INTO shipment_items(shipment_id,code_original,code_normalized,product_name,supplier,expected_boxes)
      VALUES($1,$2,regexp_replace($2,'[[:space:]_./-]+','','g'),$2,'LAB',2.5)`, [rows[0].id,code]);
  }
  const items = (await db.query<ShipmentItem>('SELECT * FROM shipment_items WHERE shipment_id=$1', [rows[0].id])).rows;
  return { id: rows[0].id, items };
}

async function projection(shipmentId: string) {
  return (await db.query<{ result: CatalogProjection }>('SELECT reception_catalog_projection($1) AS result', [shipmentId])).rows[0].result;
}

test('SQL protege el catálogo y clasifica coincidencias sin recortar ceros para decidir exactitud', async () => {
  await asUser(warehouse);
  await assert.rejects(db.query("SELECT replace_reception_catalog('[]')"), /administradores/);
  await assert.rejects(db.query('SELECT * FROM reception_catalog_products'), /permission denied/);
  await assert.rejects(db.query("SELECT match_reception_catalog(ARRAY['0001'])"), /administradores/);
  await asUser(admin);
  await db.query('SELECT replace_reception_catalog($1::jsonb)', [JSON.stringify(products)]);
  const { rows } = await db.query<{ result: string[] }>("SELECT match_reception_catalog(ARRAY['0001','01','MODELO-COMPARTIDO','0']) AS result");
  assert.deepEqual(rows[0].result, ['exact', 'leadingZero', 'ambiguous', 'unknown']);
  await db.exec('SET ROLE anon');
  await assert.rejects(projection(randomUUID()), /permission denied/);
});

test('solo identifica productos de la remesa y exige revisión para barras, ceros y ambigüedad', async () => {
  await asUser(admin);
  const target = await shipment(['0001', '02', 'DIRECTO-UNIDAD']);
  await asUser(warehouse);
  const aliases = (await projection(target.id)).aliases;
  const scan = createShipmentScanIndex(target.items, aliases);
  assert.equal(scan('0001').auto, true);
  assert.equal(scan('00001234').candidates[0]?.code_original, '0001');
  assert.equal(scan('00001234').auto, false);
  assert.equal(scan('DIRECTO-UNIDAD').auto, false);
  assert.equal(scan('02').auto, false);
  assert.equal(scan('0002').auto, false);
  assert.equal(scan('MODELO-COMPARTIDO').ambiguous, true);
  assert.equal(scan('00000999').candidates.length, 0);
  assert.equal(scan('1').candidates.length, 0);
});

test('una autorización de caja se conserva para otra remesa y no reclasifica barras del catálogo', async () => {
  await asUser(admin);
  const first = await shipment(['0001']);
  const future = await shipment(['MODELO-A']);
  await assert.rejects(db.query('SELECT verify_reception_code($1,$2,$3,true)', [future.id, first.items[0].id,'CAJA-99']), /no pertenece/);
  await assert.rejects(db.query('SELECT verify_reception_code($1,$2,$3,true)', [first.id, first.items[0].id,'00001234']), /código de barras/);
  await asUser(warehouse);
  await assert.rejects(db.query('SELECT verify_reception_code($1,$2,$3,true)', [first.id, first.items[0].id,'CAJA-99']), /administradores/);
  await asUser(admin);
  const before = await projection(future.id);
  await db.query('SELECT verify_reception_code($1,$2,$3,true)', [first.id, first.items[0].id,'CAJA-99']);
  await db.query('SELECT verify_reception_code($1,$2,$3,true)', [first.id, first.items[0].id,'CAJA-99']);
  const after = await projection(future.id);
  assert.notEqual(before.revision, after.revision);
  const scan = createShipmentScanIndex(future.items, after.aliases);
  assert.equal(scan('CAJA-99').auto, true);
  assert.equal(scan('CAJA-99').candidates[0]?.id, future.items[0].id);
  assert.equal(scan('00001234').auto, false);
});

const actualPdf = process.env.CITY_PRIVATE_PDF;
const actualCatalog = process.env.CITY_PRIVATE_CATALOG;
test('verifica los dos archivos privados originales cuando están disponibles', { skip: !actualPdf || !actualCatalog }, async () => {
  const { parseShipmentPdf } = await import('../src/features/shipments/import/pdf');
  const { basename } = await import('node:path');
  const catalog = parseCatalog(JSON.parse(readFileSync(actualCatalog!, 'utf8')));
  const manifest = await parseShipmentPdf(new Uint8Array(readFileSync(actualPdf!)), basename(actualPdf!));
  assert.equal(catalog.length, 15812);
  assert.equal(manifest.rowsDetected, 324);
  assert.equal(manifest.productCount, 299);
  assert.equal(manifest.rows.filter(row => row.expected_boxes === 0.5).length, 70);
  assert.equal(manifest.totalBoxes, 352);
  assert.deepEqual(manifest.errors, []);
});
