import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { ScannerGate } from '../src/features/reception/scanner-gate';
import { createReceptionIndex, parseBoxQuantity, receptionStats } from '../src/lib/reception';
import { calcProgress } from '../src/lib/utils';
import type { RegisterBoxReceptionResult, ShipmentStats } from '../src/types';
import type { ImportResult } from '../src/features/shipments/import/types';

const db = new PGlite({ extensions: { pg_trgm } });
const admin = randomUUID();
const warehouse = randomUUID();
const employee = randomUUID();
const stranger = randomUUID();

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
  for (const id of [admin, warehouse, employee]) {
    await db.query("INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ($1,$2,'{}')", [id, `${id}@synthetic.invalid`]);
  }
  await db.exec(`ALTER TABLE profiles DROP CONSTRAINT profiles_role_check;
    ALTER TABLE profiles ADD CONSTRAINT profiles_role_check CHECK (role IN ('admin','warehouse','employee'));`);
  await db.query("UPDATE profiles SET role='admin' WHERE id=$1", [admin]);
  await db.query("UPDATE profiles SET role='employee' WHERE id=$1", [employee]);
});
after(async () => { await db.close(); });

async function asUser(id: string) {
  await db.exec('SET ROLE authenticated');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id]);
}

async function importFixture(date: string, quantity = 1.5, requestId = randomUUID(), hash = 'b'.repeat(64), file = 'sintetico.pdf') {
  const { rows } = await db.query<{ result: ImportResult }>(`SELECT public.import_shipment_excel('DESTINO', $1::date,
    'SINTETICO', $2, $3, 2, '[]'::jsonb, $4::jsonb, $5) AS result`, [
    date, file, hash, JSON.stringify([
      { code_original: '000-12/A', product_name: 'Producto sintético', expected_boxes: quantity },
      { code_original: '000012', product_name: 'Otro sintético', expected_boxes: 2 },
    ]), requestId,
  ]);
  return rows[0].result;
}

async function product(shipmentId: string, code = '000-12/A') {
  const { rows } = await db.query<{ id: string }>('SELECT id FROM shipment_items WHERE shipment_id=$1 AND code_original=$2', [shipmentId, code]);
  return rows[0].id;
}

async function movement(shipmentId: string, itemId: string, quantity: number, options: {
  id?: string; action?: string; allowExcess?: boolean; expected?: number; undo?: string;
} = {}) {
  const { rows } = await db.query<{ result: RegisterBoxReceptionResult }>(
    'SELECT public.register_box_reception_v2($1,$2,$3,NULL,$4,$5,$6,$7,$8) AS result',
    [itemId, options.action ?? 'receive', quantity, shipmentId, options.id ?? randomUUID(), options.allowExcess ?? false,
      options.expected ?? null, options.undo ?? null]);
  return rows[0].result;
}

test('un código sostenido permanece bloqueado; una etiqueta distinta o el rearme manual permiten continuar', () => {
  const gate = new ScannerGate();
  assert.equal(gate.accept('A', false), true);
  for (let frame = 0; frame < 100; frame++) {
    assert.equal(gate.accept('', false), false);
    assert.equal(gate.accept('A', false), false);
  }
  assert.equal(gate.accept('B', true), false);
  assert.equal(gate.accept('B', false), true);
  gate.pause();
  assert.equal(gate.accept('A', false), false);
  gate.resume();
  assert.equal(gate.accept('B', false), false);
  gate.nextLabel();
  assert.equal(gate.accept('B', false), true);
  assert.equal(gate.accept('B', false), false);
});

test('índice exacto con códigos compuestos, ceros, alias ambiguos y miles de productos', () => {
  const items = Array.from({length: 5000}, (_, id) => ({ id, code_original: '000-' + id, code_normalized: '000' + id }));
  const index = createReceptionIndex([...items,
    { id: 5000, code_original: '000/3', code_normalized: '0003' },
    { id: 5001, code_original: '01-3/B/5', code_normalized: '013B5' },
  ]);
  assert.deepEqual(index.match('000-3').map(item => item.id), [3, 5000]);
  assert.equal(index.match('3').length, 0);
  assert.equal(index.match('000-4999')[0]?.id, 4999);
  assert.equal(index.match('01-3/b/5')[0]?.id, 5001);
  assert.equal(index.match('01-3/b').length, 0);
});

test('faltantes y exceso se calculan por producto; cero esperado tiene progreso cero', () => {
  const stats = receptionStats([
    { expected_boxes: 1.5, received_boxes: 4, status: 'excess' },
    { expected_boxes: 2.5, received_boxes: 0.5, status: 'partial' },
    { expected_boxes: 0.2, received_boxes: 0.1, status: 'partial' },
  ]);
  assert.equal(stats.total_valid, 2.1);
  assert.equal(stats.boxes_missing, 2.1);
  assert.equal(stats.boxes_excess, 2.5);
  assert.equal(calcProgress(stats.total_valid, stats.total_expected), 50);
  assert.equal(calcProgress(0, 0), 0);
  assert.equal(parseBoxQuantity('0,5'), 0.5);
  assert.equal(parseBoxQuantity('1.234'), null);
});

test('operación incierta: mismo identificador devuelve el evento existente sin repetir la escritura', async () => {
  await asUser(admin);
  const shipment = await importFixture('2026-12-01');
  const item = await product(shipment.shipment_id);
  await asUser(warehouse);
  const id = randomUUID();
  const first = await movement(shipment.shipment_id, item, 1, { id });
  assert.equal(first.new_quantity, 1);
  const excess = await movement(shipment.shipment_id, item, 1);
  assert.equal(excess.code, 'EXCESS_CONFIRMATION');
  const half = await movement(shipment.shipment_id, item, 0.5);
  assert.equal(half.new_quantity, 1.5);
  const replay = await movement(shipment.shipment_id, item, 1, { id });
  assert.equal(replay.event_id, first.event_id);
  assert.equal(replay.new_quantity, 1.5);
  assert.equal((await movement(shipment.shipment_id, item, 0.5, { id })).success, false);
  const count = (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM reception_events WHERE shipment_item_id=$1', [item])).rows[0];
  assert.equal(count.count, 2);
});

test('recibir todo y deshacer conservan decimales, permisos y auditoría', async () => {
  await asUser(admin);
  const shipment = await importFixture('2026-12-02', 3.75);
  const item = await product(shipment.shipment_id);
  await asUser(warehouse);
  assert.equal((await movement(shipment.shipment_id, item, 0.125)).success, false);
  assert.equal((await movement(shipment.shipment_id, item, 1, { action: 'correction' })).success, false);
  const full = await movement(shipment.shipment_id, item, 0, { action: 'receive_all' });
  assert.equal(full.new_quantity, 3.75);
  assert.equal((await movement(shipment.shipment_id, item, 0, { action: 'undo', undo: full.event_id, expected: 3.75 })).new_quantity, 0);
  assert.equal((await movement(shipment.shipment_id, item, 0, { action: 'undo', undo: full.event_id })).success, false);
  assert.equal((await movement(randomUUID(), item, 0.5)).success, false);
  await asUser(employee);
  assert.equal((await movement(shipment.shipment_id, item, 0.5)).success, false);
  await asUser(stranger);
  assert.equal((await movement(shipment.shipment_id, item, 0.5)).success, false);
  await db.exec('SET ROLE anon');
  await assert.rejects(movement(shipment.shipment_id, item, 0.5), /permission denied/);
  await asUser(admin);
  const { rows } = await db.query<{ result: { missing_boxes: number } }>('SELECT public.finalize_shipment_admin($1,true,null) AS result', [shipment.shipment_id]);
  assert.equal(rows[0].result.missing_boxes, 5.75);
});

test('importaciones nuevas idénticas se rechazan y el historial conserva totales globales entre páginas', async () => {
  await asUser(admin);
  const id = randomUUID();
  const first = await importFixture('2026-12-03', 1.5, id);
  assert.equal(first.total_boxes, 3.5);
  assert.equal((await importFixture('2026-12-03', 1.5, id)).shipment_id, first.shipment_id);
  await assert.rejects(importFixture('2026-12-03', 1.5, randomUUID(), 'a'.repeat(64), 'alias.xlsx'), /Ya existe/);
  const item = await product(first.shipment_id);
  await movement(first.shipment_id, item, 2, { allowExcess: true });
  const { rows } = await db.query<{ result: ShipmentStats }>('SELECT public.get_shipment_stats($1) AS result', [first.shipment_id]);
  assert.equal(rows[0].result.total_valid, 1.5);
  assert.equal(rows[0].result.boxes_missing, 2);
  assert.equal(rows[0].result.boxes_excess, 0.5);
  await db.exec(`INSERT INTO shipments(shipment_number,destination,shipment_date,status,total_expected_boxes)
    SELECT 'PRUEBA-' || i, 'HISTÓRICO', date '2026-11-01' + i, 'completed', 2.5 FROM generate_series(1,41) i;`);
  async function page(number: number) {
    return (await db.query<{ result: { count: number; shipments: { id: string }[]; stats: { total: number } } }>(
      "SELECT public.shipment_history_page($1, '', 'completed') AS result", [number])).rows[0].result;
  }
  const page1 = await page(1);
  const page2 = await page(2);
  assert.equal(page1.shipments.length, 20);
  assert.equal(page2.shipments.length, 20);
  assert.equal(page1.count, 42);
  assert.deepEqual(page1.stats, page2.stats);
  assert.ok(page2.shipments.every(row => !page1.shipments.some(first => first.id === row.id)));
  await asUser(warehouse);
  await assert.rejects(page(1), /Solo los administradores/);
});
