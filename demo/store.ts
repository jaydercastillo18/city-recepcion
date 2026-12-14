import type {
  Shipment,
  ShipmentItem,
  ReceptionAction,
  RegisterBoxReceptionResult,
  IncidentType,
} from "@/types";
import { receptionStats } from "@/lib/reception";
export const key = "kalihub.receiving.v1";
type Event = {
  shipment: string;
  date: string;
  detail: string;
  incident: boolean;
};
type State = { shipments: Shipment[]; items: ShipmentItem[]; events: Event[] };
function seed() {
  const db: State = { shipments: [], items: [], events: [] };
  for (let s = 0; s < 8; s++) {
    const id = String(s + 1),
      created_at = new Date(Date.now() - 86400000 * s).toISOString(),
      timestamps = { created_at, updated_at: created_at };
    const sh: Shipment = {
      ...timestamps,
      id,
      shipment_number: "KH-240" + id,
      destination: [
        "Centro Norte",
        "Parque Central",
        "Puerto Azul",
        "Valle Verde",
      ][s % 4],
      shipment_date: created_at.slice(0, 10),
      status: s >= 6 ? "completed" : s === 5 ? "draft" : "receiving",
      total_expected_boxes: 0,
      total_received_boxes: 0,
      created_by: null,
    };
    db.shipments.push(sh);
    for (let n = s; n < 300; n += 8) {
      const code = String(74000000 + n),
        expected = 5 + (n % 17),
        received =
          s >= 6
            ? expected
            : s === 5
              ? 0
              : Math.min(expected, (n * 7) % (5 + s * 4));
      const item: ShipmentItem = {
        ...timestamps,
        id: code,
        shipment_id: id,
        code_original: code,
        code_normalized: code,
        product_name:
          [
            "Organizador modular",
            "Lámpara de mesa",
            "Termo de acero",
            "Mochila urbana",
            "Cuaderno A5",
            "Cesta plegable",
            "Bandeja de bambú",
            "Jarra térmica",
            "Reloj de pared",
            "Set de vasos",
          ][n % 10] +
          " · Serie " +
          (1 + Math.floor(n / 10)),
        supplier: "Distribuidora Horizonte " + ((n % 15) + 1),
        expected_boxes: expected,
        received_boxes: received,
        status:
          received === expected ? "complete" : received ? "partial" : "pending",
      };
      db.items.push(item);
      sh.total_expected_boxes += expected;
      sh.total_received_boxes += received;
      if (received)
        db.events.push({
          shipment: id,
          date: created_at,
          detail: code + " · Recepción inicial · " + received,
          incident: false,
        });
    }
  }
  return db;
}
export function read(): State {
  const raw = localStorage.getItem(key);
  if (raw) return JSON.parse(raw);
  const data = seed();
  save(data);
  return data;
}
function save(db: State) {
  localStorage.setItem(key, JSON.stringify(db));
}
function log(db: State, shipment: string, detail: string, incident = false) {
  db.events.unshift({
    shipment,
    date: new Date().toISOString(),
    detail,
    incident,
  });
  save(db);
}
const fail = { success: false, error: "Operación no válida o remesa cerrada" };
export async function registerBoxReception(
  code: string,
  action: ReceptionAction,
  q: number,
  id: string,
  notes?: string,
): Promise<RegisterBoxReceptionResult> {
  const db = read(),
    sh = db.shipments.find((x) => x.id === id),
    i = db.items.find((x) => x.shipment_id === id && x.id === code);
  if (
    !sh ||
    sh.status !== "receiving" ||
    !i ||
    !Number.isFinite(q) ||
    q < 0 ||
    q > 99999 ||
    !["receive", "correction", "reset"].includes(action)
  )
    return fail;
  const prev = i.received_boxes,
    next =
      Math.round(
        (action === "reset" ? 0 : action === "receive" ? prev + q : q) * 100,
      ) / 100;
  if (next > 99999) return fail;
  i.received_boxes = next;
  i.status =
    next > i.expected_boxes
      ? "excess"
      : next === i.expected_boxes
        ? "complete"
        : next
          ? "partial"
          : "pending";
  sh.total_received_boxes =
    Math.round((sh.total_received_boxes + next - prev) * 100) / 100;
  log(
    db,
    id,
    code +
      " · " +
      action +
      " · " +
      prev +
      " → " +
      next +
      " " +
      (notes || "").slice(0, 200),
  );
  return {
    success: true,
    new_quantity: next,
    previous_quantity: prev,
    status: i.status,
    action,
    item_id: code,
  };
}
export async function createIncidentAction(input: {
  shipmentId: string;
  shipmentItemId?: string;
  type: IncidentType;
  description: string;
}) {
  const db = read(),
    i = db.items.find(
      (x) =>
        x.id === input.shipmentItemId && x.shipment_id === input.shipmentId,
    );
  if (
    !i ||
    !db.shipments.some(
      (s) => s.id === input.shipmentId && s.status === "receiving",
    ) ||
    !input.description.trim() ||
    input.description.length > 1000
  )
    return fail;
  const msg = input.type + " · " + input.description;
  i.observations = [...(i.observations || []), msg];
  log(db, input.shipmentId, i.id + " · " + msg, true);
  return { success: true, error: undefined };
}
function summary(db: State, id: string) {
  const items = db.items.filter((x) => x.shipment_id === id),
    r = receptionStats(items);
  return {
    expectedBoxes: r.total_expected,
    receivedBoxes: r.total_received,
    missingBoxes: r.boxes_missing,
    extraBoxes: r.total_received + r.boxes_missing - r.total_expected,
    pendingCount: r.total_pending,
    partialCount: r.total_partial,
    completeCount: r.total_complete,
    excessCount: r.total_excess,
    incidentsCount: db.events.filter((x) => x.incident && x.shipment === id)
      .length,
    itemsCount: items.length,
    canFinalize: db.shipments.some(
      (x) => x.id === id && x.status === "receiving",
    ),
  };
}
export type FinalizeSummary = ReturnType<typeof summary>;
export async function getShipmentFinalizeSummary(
  id: string,
): Promise<{ summary?: FinalizeSummary; error?: string }> {
  return { summary: summary(read(), id) };
}
export async function finalizeShipmentAction(
  id: string,
  confirm = false,
  notes = "",
) {
  const db = read(),
    sh = db.shipments.find((x) => x.id === id),
    s = summary(db, id);
  if (!sh || !s.canFinalize || (s.missingBoxes && !confirm)) return fail;
  sh.status = "completed";
  sh.finalized_with_shortage = !!s.missingBoxes;
  sh.missing_boxes_at_finalization = s.missingBoxes;
  sh.finalized_at = new Date().toISOString();
  sh.finalization_notes = notes.slice(0, 500);
  log(db, id, "Cierre · " + sh.finalization_notes);
  location.reload();
  return { success: true, error: undefined };
}
export type DeleteShipmentSummary = {
  shipment: Shipment;
  itemsCount: number;
  eventsCount: number;
  incidentsCount: number;
};
export async function getShipmentDeleteSummary(
  id: string,
): Promise<{ summary?: DeleteShipmentSummary; error?: string }> {
  const db = read(),
    shipment = db.shipments.find((x) => x.id === id);
  return shipment
    ? {
        summary: {
          shipment,
          ...summary(db, id),
          eventsCount: db.events.filter((x) => x.shipment === id).length,
        },
      }
    : fail;
}
export async function deleteShipmentAction(id: string, confirmation: string) {
  const db = read();
  if (
    !db.shipments.some((x) => x.id === id && x.shipment_number === confirmation)
  )
    return fail;
  db.shipments = db.shipments.filter((x) => x.id !== id);
  db.items = db.items.filter((x) => x.shipment_id !== id);
  log(db, id, "Eliminación " + confirmation);
  location.reload();
  return { success: true, error: undefined };
}
export async function report(id: string, pdf: boolean) {
  const head = ["Código", "Producto", "Proveedor", "Esperadas", "Recibidas"];
  const rows = read()
    .items.filter((i) => i.shipment_id === id)
    .map((i) => [
      i.id,
      i.product_name,
      i.supplier || "",
      String(i.expected_boxes),
      String(i.received_boxes),
    ]);
  if (!pdf)
    return new Blob(
      ["\ufeff" + [head, ...rows].map((row) => row.join(";")).join("\r\n")],
      { type: "text/csv" },
    );
  const { jsPDF } = await import("jspdf"),
    { autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF();
  doc.text("KaliHub / Remesa " + id + " · Datos ficticios", 14, 16);
  autoTable(doc, { startY: 22, head: [head], body: rows });
  return doc.output("blob");
}
