"use client";
import { useEffect, useState } from "react";
import History from "@/features/shipments/components/shipment-history";
import Receive from "@/features/reception/components/shipment-reception-client";
import Quick from "@/features/reception/components/quick-reception-client";
import { key, read } from "@/store";
import { searchItems } from "@/lib/search/search";
export default function Demo() {
  const [state, set] = useState<{
      db: ReturnType<typeof read>;
      view: string;
    }>(),
    [q, query] = useState("");
  useEffect(() => {
    function load() {
      set({ db: read(), view: location.hash.slice(1) });
    }
    load();
    window.addEventListener("hashchange", load);
    return () => window.removeEventListener("hashchange", load);
  }, []);
  if (!state) return <p role="status">Preparando remesas…</p>;
  const { db, view } = state,
    [id, mode] = view.split("/"),
    sh = db.shipments.find((x) => x.id === id),
    Client = mode ? Quick : Receive;
  return (
    <main className="mx-auto max-w-6xl p-4 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <a href="#envios" className="text-xl font-bold">
          CITY <span className="text-blue-300">Recepción</span>
        </a>
        {view && (
          <nav className="flex gap-4 flex-wrap text-sm">
            <a href="#envios">Remesas</a>
            <a href="#catalogo">Catálogo</a>
            <a href="#auditoria">Movimientos</a>
            <button
              className="text-amber-300"
              onClick={() => {
                if (
                  confirm(
                    "¿Restablecer todos los datos de prueba en este navegador?",
                  )
                ) {
                  localStorage.removeItem(key);
                  location.replace("/#envios");
                  location.reload();
                }
              }}
            >
              Restablecer
            </button>
          </nav>
        )}
      </header>
      {!view ? (
        <section className="card-base px-7 py-20 sm:p-24 bg-gradient-to-br from-blue-950 to-slate-900">
          <p className="text-blue-300 tracking-widest">KALIHUB / LOGÍSTICA</p>
          <h1 className="text-4xl sm:text-6xl font-bold my-6">
            Recepción de mercadería
          </h1>
          <p className="text-slate-300 mb-8">
            Escanea, verifica y documenta cada entrega. Prueba el código
            74000000 en KH-2401.
          </p>
          <a className="btn-primary" href="#envios">
            Explorar demostración
          </a>
        </section>
      ) : sh ? (
        <Client
          key={view}
          shipment={sh}
          initialItems={db.items.filter((i) => i.shipment_id === id)}
          isAdmin
        />
      ) : view === "catalogo" ? (
        <>
          <h1 className="text-2xl mb-4">
            Catálogo · {db.items.length} productos
          </h1>
          <input
            className="import-input mb-4"
            aria-label="Buscar producto"
            placeholder="Código, producto o proveedor"
            value={q}
            onChange={(e) => query(e.target.value)}
          />
          {(q ? searchItems(db.items, q) : db.items).map((i) => (
            <a
              key={i.id}
              className="block border-b border-slate-700 py-3"
              href={"#" + i.shipment_id}
            >
              {i.id} · {i.product_name} · {i.supplier}
            </a>
          ))}
        </>
      ) : view === "auditoria" ? (
        <>
          <h1 className="text-2xl">Movimientos e incidencias</h1>
          {db.events.map((e, k) => (
            <p key={k} className="border-b border-slate-700 py-3 break-words">
              {new Date(e.date).toLocaleString("es")} · KH-240{e.shipment} ·{" "}
              {e.detail}
            </p>
          ))}
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold mb-5">Control de remesas</h1>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
            {db.shipments.map((s) => (
              <a
                href={"#" + s.id}
                key={s.id}
                className="card-base p-4 hover:border-blue-400"
              >
                {s.shipment_number}
                <p className="text-sm text-slate-300">
                  {s.total_received_boxes} / {s.total_expected_boxes} cajas
                </p>
                <progress
                  aria-label={s.shipment_number}
                  className="w-full accent-blue-400"
                  value={s.total_received_boxes}
                  max={s.total_expected_boxes}
                />
              </a>
            ))}
          </div>
          <History shipments={db.shipments} />
        </>
      )}
      <footer className="my-8 text-sm text-slate-400">
        Demostración de software desarrollada por KaliHub. Los datos presentados
        son ficticios.
      </footer>
    </main>
  );
}
