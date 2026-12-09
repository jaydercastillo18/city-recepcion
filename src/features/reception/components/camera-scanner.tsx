'use client';

import { useState } from 'react';
import { Camera, Flashlight, Pause, Play } from 'lucide-react';
import { useScannerSession, type ScannerOptions } from '../hooks/use-scanner-session';
import { boxDifference, parseBoxQuantity } from '@/lib/reception';

type Props = Omit<ScannerOptions, 'enabled'> & { isAdmin?: boolean; quick?: boolean };

export default function CameraScanner(props: Props) {
  const [open, setOpen] = useState(Boolean(props.quick));
  if (open) return <ScannerSession {...props} />;
  return <button type="button" onClick={() => setOpen(true)} className="btn-ghost min-h-12">
    <Camera className="size-5" aria-hidden="true" /> Abrir escáner
  </button>;
}

function ScannerSession({ quick, isAdmin, ...props }: Props) {
  const [cameraEnabled, setCameraEnabled] = useState(!quick);
  const [code, setCode] = useState('');
  const [keyboardAutomatic, setKeyboardAutomatic] = useState(false);
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [videoRef, scanner] = useScannerSession({ ...props, enabled: cameraEnabled });
  const item = scanner.selected;
  const last = scanner.history[0];
  const disabled = scanner.pending || scanner.unconfirmed;
  const remaining = item ? boxDifference(item.expected_boxes, item.received_boxes) : 0;
  const manualQuantity = parseBoxQuantity(quantity);

  function move(amount: number) {
    if (!item) return;
    const excess = amount > remaining;
    if (excess && !window.confirm(`Quedan ${Math.max(0, remaining)} cajas pendientes. ¿Confirmas registrar ${amount} cajas?`)) return;
    void scanner.record(item, { action: 'receive', quantity: amount, allowExcess: excess });
  }

  return (
    <section className="card-base p-3 sm:p-4 space-y-3 w-full min-w-0" aria-label="Escáner de recepción">
      <form className="flex gap-2" onSubmit={event => {
        event.preventDefault();
        if (!disabled && code.trim()) { scanner.manual(code, keyboardAutomatic); setCode(''); }
      }}>
        <input value={code} onChange={event => setCode(event.target.value)} aria-label="Código de producto"
          placeholder="Código o pistola lectora" className="input-search min-w-0 flex-1" autoComplete="off"
          autoCapitalize="off" spellCheck={false} maxLength={120}
          onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }} />
        <button className="btn-primary min-h-12 px-3" disabled={disabled || !code.trim()}>{keyboardAutomatic ? 'Leer' : 'Buscar'}</button>
      </form>
      <label className="flex items-center gap-2 min-h-10 text-sm text-slate-300">
        <input type="checkbox" className="size-5" checked={keyboardAutomatic} disabled={disabled}
          onChange={event => setKeyboardAutomatic(event.target.checked)} /> Registrar +1 con pistola (Enter)
      </label>

      {last && <div className="rounded-lg border border-emerald-800 bg-emerald-950/50 p-3" role="status">
        <p className="text-sm font-semibold text-emerald-200">Último movimiento · {last.delta > 0 ? '+' : ''}{last.delta} caja(s)</p>
        <p className="break-words text-white">{last.item.product_name}</p>
        <p className="text-sm text-slate-300">{last.item.received_boxes} de {last.item.expected_boxes} cajas</p>
      </div>}

      {scanner.feedback && <p role={scanner.feedback.error ? 'alert' : 'status'}
        className={scanner.feedback.error ? 'text-amber-200 break-words' : 'text-slate-200'}>{scanner.feedback.message}</p>}
      {scanner.unconfirmed && <button className="btn-primary min-h-12" disabled={scanner.pending} onClick={scanner.resolve}>
        Resolver el mismo movimiento
      </button>}
      {scanner.feedback?.candidates && <ul className="space-y-2 max-h-64 overflow-auto">
        {scanner.feedback.candidates.map(candidate => <li key={candidate.id}>
          <button className="btn-ghost w-full min-h-12 text-left justify-start" disabled={disabled} onClick={() => scanner.select(candidate)}>
            {candidate.product_name} · {candidate.supplier || 'Sin proveedor'} · {candidate.code_original}
          </button>
        </li>)}
      </ul>}

      {item && <div className="space-y-3 rounded-lg border border-purple-800 p-3">
        <div>
          <p className="text-sm text-fuchsia-200 break-all">{item.code_original}</p>
          <h2 className="font-bold text-white break-words">{item.product_name}</h2>
          <p className="text-sm text-slate-300">{item.received_boxes} de {item.expected_boxes} cajas · {Math.max(0, remaining)} pendientes</p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {[0.5, 1, 2].map(amount => <button className="btn-success min-h-12 px-2" key={amount}
            disabled={disabled} onClick={() => move(amount)}>+{amount}</button>)}
        </div>
        <button className="btn-ghost min-h-12 w-full" disabled={disabled || remaining <= 0}
          onClick={() => void scanner.record(item, { action: 'receive_all', quantity: 0, notes: 'Recibir todo' })}>Recibir todo</button>
        {isAdmin && <details className="rounded border border-slate-700 p-2">
          <summary className="cursor-pointer py-2 text-sm">Corregir cantidad recibida</summary>
          <form key={item.id} className="space-y-2" onSubmit={event => {
            event.preventDefault();
            if (manualQuantity === null || !reason.trim()) return;
            if (manualQuantity > item.expected_boxes && !window.confirm('¿Confirmas registrar la cantidad con excedente?')) return;
            void scanner.record(item, { action: 'correction', quantity: manualQuantity, expectedReceived: item.received_boxes, notes: reason.trim() });
            setQuantity(''); setReason('');
          }}>
            <input className="input-search" aria-label="Cantidad recibida" placeholder="Cantidad recibida" value={quantity}
              onChange={event => setQuantity(event.target.value)} inputMode="decimal" />
            <input className="input-search" aria-label="Motivo de corrección" placeholder="Motivo" value={reason}
              onChange={event => setReason(event.target.value)} maxLength={2000} />
            <button className="btn-ghost min-h-12" disabled={disabled || manualQuantity === null || !reason.trim()}>Guardar corrección</button>
          </form>
        </details>}
      </div>}

      {last?.canUndo && !item && <button className="btn-ghost min-h-12" disabled={disabled}
        onClick={() => {
          if (window.confirm('¿Deshacer el último movimiento? Se guardará en el historial.')) {
            scanner.pause();
            void scanner.record(last.item, { action: 'undo', quantity: 0,
              expectedReceived: last.item.received_boxes, reversesEventId: last.id });
          }
        }}>Deshacer último movimiento</button>}

      {cameraEnabled ? <div className="space-y-2">
        <video ref={videoRef} autoPlay muted playsInline className="w-full aspect-video max-h-72 bg-black rounded-lg object-contain" />
        {scanner.camera.error && <p role="alert" className="text-sm text-amber-200">{scanner.camera.error}</p>}
        {scanner.camera.ready && <>
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost min-h-12" disabled={disabled} onClick={scanner.paused ? scanner.resume : scanner.pause}>
              {scanner.paused ? <Play className="size-4" /> : <Pause className="size-4" />}
              {scanner.paused ? 'Reanudar' : 'Pausar'}
            </button>
            {scanner.torch || scanner.camera.torch ? <button className="btn-ghost min-h-12" aria-pressed={scanner.torch}
              onClick={() => void scanner.toggleTorch()}><Flashlight className="size-4" /> Linterna</button> : null}
            <button className="btn-ghost min-h-12" disabled={disabled} onClick={() => void scanner.readText()}>Leer OCR</button>
          </div>
          <label className="flex items-center gap-2 min-h-11 text-sm">
            <input type="checkbox" className="size-5" checked={scanner.automatic} disabled={disabled}
              onChange={event => scanner.setAutomatic(event.target.checked)} /> Registrar +1 al leer un código
          </label>
          <button type="button" className="btn-primary min-h-12 w-full" disabled={disabled} onClick={scanner.nextLabel}>
            Ya cambié de caja · mismo código
          </button>
          <p className="text-xs text-slate-300">Retira la caja anterior antes de usar este botón. Los códigos distintos se leen al instante.</p>
        </>}
      </div> : <button className="btn-primary min-h-12 w-full" onClick={() => setCameraEnabled(true)}>
        <Camera className="size-5" aria-hidden="true" /> Activar cámara
      </button>}

      {scanner.pending && <p role="status" className="text-fuchsia-200">Esperando confirmación…</p>}
      {scanner.history.length > 0 && <details className="border-t border-slate-700 pt-2">
        <summary className="cursor-pointer py-2 text-sm font-medium">Movimientos de esta sesión</summary>
        <ul className="divide-y divide-slate-800 max-h-64 overflow-auto">
          {scanner.history.map(entry => <li key={entry.id} className="py-2 text-sm break-words">
            <time className="text-slate-300">{entry.time}</time> · {entry.item.code_original} · {entry.item.product_name} · {entry.delta > 0 ? '+' : ''}{entry.delta}
          </li>)}
        </ul>
      </details>}
    </section>
  );
}
