'use client';

import { useRef, useState } from 'react';

export default function CatalogUpload() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  return <details className="card-base p-3 text-sm">
    <summary className="cursor-pointer font-semibold">Catálogo privado</summary>
    <form className="mt-3 flex flex-wrap items-center gap-3" onSubmit={async event => {
      event.preventDefault();
      if (lock.current) return;
      const form = new FormData(event.currentTarget);
      lock.current = true;
      setBusy(true);
      setMessage('');
      setFailed(false);
      try {
        const response = await fetch('/api/reception/catalog', { method: 'POST', body: form });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? 'No se pudo cargar el catálogo.');
        setMessage(`${result.products.toLocaleString('es-PE')} productos cargados.`);
      } catch (error) {
        setFailed(true);
        setMessage(error instanceof Error ? error.message : 'No se pudo cargar el catálogo.');
      } finally {
        lock.current = false;
        setBusy(false);
      }
    }}>
      <input className="min-w-0 max-w-full" type="file" name="file" aria-label="Archivo JSON del catálogo" accept=".json,application/json" disabled={busy} required />
      <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Validando…' : 'Actualizar catálogo'}</button>
    </form>
    {message && <p className="mt-2" role={failed ? 'alert' : 'status'}>{message}</p>}
  </details>;
}
