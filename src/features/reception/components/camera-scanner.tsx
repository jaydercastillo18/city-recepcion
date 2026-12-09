'use client';

import { useState, type RefObject } from 'react';
import { Camera, Check, ChevronDown, Flashlight, Keyboard, Pause, Play, ScanLine, ScanText, X } from 'lucide-react';
import { useScannerSession, type ScannerOptions } from '../hooks/use-scanner-session';
import { boxDifference, parseBoxQuantity } from '@/lib/reception';
import type { ShipmentItem } from '@/types';
import { searchItems } from '@/lib/search/search';
import { verifyReceptionCode } from '@/features/catalog/actions';
import { cn } from '@/lib/utils';
import './industrial-reception.css';

type Props = Omit<ScannerOptions, 'enabled'> & { isAdmin?: boolean };
type Scanner = ReturnType<typeof useScannerSession>[1];

export default function CameraScanner({ isAdmin, ...options }: Props) {
  const [open, setOpen] = useState(false);
  return open ? <InlineScanner options={options} isAdmin={isAdmin} /> : <button type="button" onClick={() => setOpen(true)} className="btn-ghost min-h-12">
    <Camera className="size-5" aria-hidden="true" /> Abrir escáner
  </button>;
}

function InlineScanner({ options, isAdmin }: { options: Omit<ScannerOptions, 'enabled'>; isAdmin?: boolean }) {
  const [videoRef, scanner] = useScannerSession({ ...options, enabled: true });
  return <div className="industrial-inline">
    <ScannerView videoRef={videoRef} scanner={scanner} isAdmin={isAdmin} shipmentId={options.shipmentId} items={options.items} />
    <details className="industrial-session-log">
      <summary>Movimientos de esta sesión</summary>
      <ScannerHistory scanner={scanner} />
    </details>
  </div>;
}

export function ScannerView({ videoRef, scanner, isAdmin, shipmentId, items }: {
  videoRef: RefObject<HTMLVideoElement | null>; scanner: Scanner; isAdmin?: boolean; shipmentId: string; items: ShipmentItem[];
}) {
  const [manualOpen, setManualOpen] = useState(false);
  const [keyboardAutomatic, setKeyboardAutomatic] = useState(false);
  const [code, setCode] = useState('');
  const [zoomOpen, setZoomOpen] = useState(false);
  const [zoomDraft, setZoomDraft] = useState<number | null>(null);
  const review = scanner.selected;
  const last = scanner.history[0];
  const feedback = scanner.feedback;
  const disabled = scanner.pending || scanner.unconfirmed;
  const live = scanner.camera.status === 'active';
  const paused = manualOpen || scanner.paused || scanner.suspended;
  const labels = scanner.unconfirmed ? 'Guardado pendiente'
    : scanner.saving ? 'Guardando recepción…'
    : scanner.ocrPending ? 'Leyendo texto…'
    : scanner.camera.status === 'error' ? 'Cámara no disponible'
    : scanner.camera.status === 'hidden' ? 'Cámara en pausa'
    : !scanner.catalogReady ? 'Preparando códigos…'
    : !live ? 'Preparando cámara…'
    : review ? 'Producto detectado' : paused ? 'Escáner pausado' : 'Escáner activo';
  const canResume = manualOpen || scanner.paused;
  const showLast = last && !review && !feedback && !scanner.pending && !scanner.unconfirmed;
  const expanded = !review && !feedback && !manualOpen && !showLast && !scanner.unconfirmed;

  function openManual(open: boolean) {
    scanner.blockCameraInput(open);
    setManualOpen(open);
  }

  return <section className="industrial-scanner" data-expanded={expanded} aria-label="Escáner de recepción">
    <div className="scan-lens" data-camera={scanner.camera.status}>
      <video ref={videoRef} autoPlay muted playsInline aria-label="Vista de cámara" />
      <div className={cn('scan-state', live && !paused && !disabled && 'is-live')} role="status">
        <span />{labels}
      </div>

      {live && <div className={cn('scan-target', paused && 'is-paused')} aria-hidden="true"><i /><i /><i /><i /><b /></div>}
      {live && !paused && !disabled && <p className="scan-hint">Alinea el código con la línea</p>}
      {scanner.catalogReady && scanner.camera.status === 'preparing' && <div className="scan-camera-notice">
        <p>Si el navegador pide permiso, acepta para abrir la cámara. También puedes buscar un código en Manual.</p>
      </div>}
      {scanner.camera.message && <div className="scan-camera-notice">
        <Camera size={26} aria-hidden="true" />
        <p role="alert">{scanner.camera.message}</p>
        <button type="button" className="industrial-button" onClick={scanner.retry}>Volver a abrir cámara</button>
      </div>}

      {live && scanner.camera.zoom && <div className="scan-zoom">
        {zoomOpen && <input type="range" aria-label="Nivel de zoom" min={scanner.camera.zoom.min} max={scanner.camera.zoom.max}
          step={scanner.camera.zoom.step || 0.1} value={zoomDraft ?? scanner.zoom ?? scanner.camera.zoom.min}
          onChange={event => setZoomDraft(Number(event.target.value))}
          onPointerUp={event => { void scanner.changeZoom(Number(event.currentTarget.value)); setZoomDraft(null); }}
          onBlur={event => { if (zoomDraft !== null) void scanner.changeZoom(Number(event.currentTarget.value)); setZoomDraft(null); }}
          onKeyUp={event => { if (zoomDraft !== null) void scanner.changeZoom(Number(event.currentTarget.value)); setZoomDraft(null); }} />}
        <button type="button" aria-label="Ajustar zoom" aria-expanded={zoomOpen}
          onClick={() => setZoomOpen(open => !open)}>{(scanner.zoom ?? 1).toLocaleString('es-PE', { maximumFractionDigits: 1 })}×</button>
      </div>}
    </div>

    <div className="scan-tools" role="group" aria-label="Controles del escáner">
      <button type="button" aria-pressed={scanner.torch} disabled={!live || !scanner.camera.torch} onClick={() => void scanner.toggleTorch()}>
        <Flashlight size={20} aria-hidden="true" /> Linterna
      </button>
      <button type="button" disabled={disabled || (!live && !canResume)}
        onClick={() => {
          if (!canResume) { scanner.pause(); return; }
          openManual(false);
          scanner.clearReview();
          if (scanner.camera.status === 'error') scanner.retry();
        }}>
        {canResume ? <Play size={20} aria-hidden="true" /> : <Pause size={20} aria-hidden="true" />}
        {canResume ? 'Reanudar' : 'Pausar'}
      </button>
      <button type="button" disabled={!live || disabled} onClick={() => { openManual(false); void scanner.readText(); }}>
        <ScanText size={20} aria-hidden="true" /> OCR
      </button>
      <button type="button" aria-expanded={manualOpen} onClick={() => openManual(!manualOpen)}>
        <Keyboard size={20} aria-hidden="true" /> Manual
      </button>
    </div>
    {scanner.catalogReady && !scanner.catalogAvailable && <p className="scan-notice" role="status">
      El catálogo no está disponible. Las lecturas requieren confirmación.
    </p>}
    {scanner.optionError && <p className="scan-notice" role="alert">{scanner.optionError}</p>}

    {manualOpen && <div className="scan-review">
      <form className="scan-form" onSubmit={event => {
        event.preventDefault();
        if (disabled || !code.trim()) return;
        scanner.manual(code, keyboardAutomatic);
        setCode('');
        if (!keyboardAutomatic) openManual(false);
      }}>
        <input className="industrial-input" autoFocus value={code} onChange={event => setCode(event.target.value)}
          aria-label="Código de producto" placeholder="Código o pistola lectora" autoComplete="off"
          autoCapitalize="off" spellCheck={false} maxLength={120}
          onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }} />
        <button className="industrial-button" disabled={disabled || !code.trim()}>{keyboardAutomatic ? 'Leer' : 'Buscar'}</button>
      </form>
      <details className="scan-preferences">
        <summary>Opciones de lectura <ChevronDown size={16} aria-hidden="true" /></summary>
        <label><input type="checkbox" checked={keyboardAutomatic} disabled={disabled} onChange={event => setKeyboardAutomatic(event.target.checked)} /> Registrar +1 con pistola (Enter)</label>
        <label><input type="checkbox" checked={scanner.automatic} disabled={disabled} onChange={event => scanner.setAutomatic(event.target.checked)} /> Registrar +1 con la cámara</label>
      </details>
    </div>}

    {feedback && !review && <div className="scan-review scan-warning" role={feedback.candidates ? undefined : 'alert'}>
      <div className="scan-row">
        <div className="min-w-0">
          <h2>{feedback.kind === 'unknown' ? 'Código desconocido' : feedback.kind === 'ambiguous' ? 'Selecciona un producto' : 'Revisa la lectura'}</h2>
          <p>{feedback.message}</p>
        </div>
        <button type="button" className="industrial-icon" aria-label="Descartar aviso" disabled={disabled} onClick={scanner.clearReview}><X size={19} /></button>
      </div>
      {isAdmin && feedback.kind === 'unknown' && feedback.message.length <= 160 && scanner.catalogAvailable &&
        <LinkScannedCode key={feedback.message} code={feedback.message} shipmentId={shipmentId} items={items} scanner={scanner} />}
      {feedback.candidates && <ul className="scan-candidates">
        {feedback.candidates.map(candidate => <li key={candidate.id}>
          <button type="button" disabled={disabled} onClick={() => scanner.select(candidate)}>
            <span>{candidate.product_name}</span><small>{candidate.code_original} · {candidate.supplier || 'Sin proveedor'}</small>
          </button>
        </li>)}
      </ul>}
    </div>}

    {review && <ProductReview key={review.id} item={review} scanner={scanner} isAdmin={isAdmin} />}
    {showLast && (
      <div className="scan-success" role="status">
        <div className="scan-row">
          <Check size={22} aria-hidden="true" />
          <div className="min-w-0">
            <p className="scan-success-label">Recepción confirmada · {last.delta > 0 ? '+' : ''}{last.delta} {Math.abs(last.delta) === 1 ? 'caja' : 'cajas'}</p>
            <h2>{last.item.product_name}</h2>
            <p className="scan-product-code">{last.item.code_original} · {last.item.received_boxes} de {last.item.expected_boxes} cajas</p>
          </div>
          <button type="button" className="industrial-icon" aria-label="Ver controles del último producto" onClick={() => scanner.select(last.item)}><ChevronDown size={20} /></button>
        </div>
        {live && scanner.canRearm && !manualOpen && <button type="button" className="industrial-button industrial-secondary scan-rearm"
          onClick={scanner.nextLabel}><ScanLine size={19} aria-hidden="true" /> Ya cambié de caja</button>}
      </div>
    )}
  </section>;
}

function LinkScannedCode({ code, shipmentId, items, scanner }: {
  code: string; shipmentId: string; items: ShipmentItem[]; scanner: Scanner;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [item, setItem] = useState<ShipmentItem>();
  const [isBox, setIsBox] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(false);
  if (!open) return <button type="button" className="industrial-button industrial-secondary" onClick={() => setOpen(true)}>
    Vincular a un producto de la remesa
  </button>;

  async function confirm() {
    if (!item || saving || saved) return;
    setSaving(true);
    try {
      const result = await verifyReceptionCode(shipmentId, item.id, code, isBox);
      if (result.error) { setMessage(result.error); return; }
      const ready = await scanner.refreshCatalog();
      setSaved(true);
      setMessage(ready ? 'Código vinculado. Vuelve a escanear para recibir.' : 'Código guardado. Actualiza la remesa antes de volver a escanear.');
    } catch { setMessage('No se pudo confirmar la asociación. Reenvía los mismos datos para verificar.'); }
    finally { setSaving(false); }
  }

  return <div className="scan-correction">
    {!saved && (item ? <>
      <p>{item.product_name} · {item.code_original || 'Sin código en la remesa'}</p>
      <label><input type="checkbox" checked={isBox} disabled={saving} onChange={event => setIsBox(event.target.checked)} /> Verifiqué que este código corresponde a una caja completa</label>
      <div className="scan-actions">
        <button type="button" className="industrial-button industrial-secondary" disabled={saving} onClick={() => { setItem(undefined); setIsBox(false); }}>Cambiar producto</button>
        <button type="button" className="industrial-button" disabled={saving} onClick={() => void confirm()}>{saving ? 'Guardando…' : 'Confirmar vínculo'}</button>
      </div>
    </> : <>
      <input type="search" aria-label="Buscar producto para vincular" placeholder="Código o nombre" className="industrial-input" value={query}
        onChange={event => setQuery(event.target.value)} />
      {query.trim() && <ul className="scan-candidates">{searchItems(items, query).slice(0, 20).map(candidate => <li key={candidate.id}>
        <button type="button" onClick={() => { setItem(candidate); setMessage(''); }}>
          {candidate.product_name}<small>{candidate.code_original} · {candidate.supplier}</small>
        </button>
      </li>)}</ul>}
    </>)}
    {message && <p role={saved ? 'status' : 'alert'}>{message}</p>}
  </div>;
}

function ProductReview({ item, scanner, isAdmin }: {
  item: NonNullable<Scanner['selected']>; scanner: Scanner; isAdmin?: boolean;
}) {
  const [correction, setCorrection] = useState(false);
  const [quantity, setQuantity] = useState(String(item.received_boxes));
  const [reason, setReason] = useState('');
  const [excess, setExcess] = useState<number | null>(null);
  const disabled = scanner.pending || scanner.unconfirmed;
  const remaining = Math.max(0, boxDifference(item.expected_boxes, item.received_boxes));
  const parsed = parseBoxQuantity(quantity);
  const feedback = scanner.feedback;

  function move(amount: number) {
    if (amount > remaining) { setExcess(amount); return; }
    void scanner.record(item, { action: 'receive', quantity: amount });
  }

  function saveCorrection() {
    if (parsed === null || !reason.trim()) return;
    void scanner.record(item, { action: 'correction', quantity: parsed, expectedReceived: item.received_boxes, notes: reason.trim() });
  }

  const correctionExcess = parsed !== null && parsed > item.expected_boxes;
  const [confirmCorrection, setConfirmCorrection] = useState(false);

  return <div className="scan-review" aria-label="Producto detectado">
    <div className="scan-row">
      <div className="min-w-0">
        <p className="scan-product-code">{item.code_original || 'Sin código'}</p>
        <h2>{item.product_name}</h2>
      </div>
      <button type="button" className="industrial-icon" aria-label="Cerrar producto" disabled={disabled} onClick={scanner.clearReview}><X size={19} /></button>
    </div>
    <dl className="scan-counts">
      <div><dt>Esperadas</dt><dd>{item.expected_boxes}</dd></div>
      <div><dt>Recibidas</dt><dd>{item.received_boxes}</dd></div>
      <div><dt>Pendientes</dt><dd>{remaining}</dd></div>
    </dl>
    {feedback && <div className="scan-notice" role={feedback.kind === 'fraction' || feedback.kind === 'catalog' ? 'status' : 'alert'}>
      {feedback.kind === 'connection' && <strong>Error de conexión</strong>}
      <p>{feedback.message}</p>
    </div>}
    {scanner.unconfirmed && !feedback && <p className="scan-notice" role="status">Hay un movimiento pendiente de confirmación.</p>}
    {scanner.unconfirmed ? <button type="button" className="industrial-button" disabled={scanner.saving} onClick={scanner.resolve}>
      Resolver el mismo movimiento
    </button> : null}
    {!scanner.unconfirmed && (excess !== null ? <div className="scan-notice" role="group" aria-label="Confirmar excedente">
      <strong>Confirmar excedente</strong>
      <p>Registrar +{excess} cajas con {remaining} pendientes.</p>
      <div className="scan-actions">
        <button type="button" className="industrial-button industrial-secondary" onClick={() => setExcess(null)}>Cancelar</button>
        <button type="button" className="industrial-button industrial-warning" disabled={disabled} onClick={() => {
          void scanner.record(item, { action: 'receive', quantity: excess, allowExcess: true });
          setExcess(null);
        }}>Confirmar +{excess}</button>
      </div>
    </div> : <>
      <div className="scan-amounts" role="group" aria-label="Cantidad a recibir">
        {[0.5, 1, 2].map(amount => <button type="button" key={amount} className="industrial-button" disabled={disabled}
          onClick={() => move(amount)}>+{amount}</button>)}
      </div>
      <div className="scan-actions">
        <button type="button" className="industrial-button industrial-secondary" disabled={disabled || remaining <= 0}
          onClick={() => void scanner.record(item, { action: 'receive_all', quantity: 0, notes: 'Recibir todo' })}>Recibir todo</button>
        {isAdmin && <button type="button" className="industrial-button industrial-secondary" aria-expanded={correction}
          disabled={disabled} onClick={() => { setCorrection(!correction); setConfirmCorrection(false); }}>Corregir</button>}
      </div>
    </>)}
    {correction && !scanner.unconfirmed && <form className="scan-correction" onSubmit={event => {
      event.preventDefault();
      if (correctionExcess && !confirmCorrection) { setConfirmCorrection(true); return; }
      saveCorrection();
    }}>
      <label>Cantidad recibida<input className="industrial-input" value={quantity} inputMode="decimal"
        onChange={event => { setQuantity(event.target.value); setConfirmCorrection(false); }} /></label>
      <label>Motivo<input className="industrial-input" value={reason} maxLength={2000} onChange={event => setReason(event.target.value)} /></label>
      {confirmCorrection && <p className="scan-notice" role="status">La corrección supera lo esperado. Confirma el excedente.</p>}
      <button className="industrial-button" disabled={disabled || parsed === null || !reason.trim()}>{confirmCorrection ? 'Confirmar corrección' : 'Guardar corrección'}</button>
    </form>}
  </div>;
}

export function ScannerHistory({ scanner }: { scanner: Scanner }) {
  const last = scanner.history[0];
  const [confirmUndo, setConfirmUndo] = useState(false);
  return <div className="scan-history">
    {last?.canUndo && (confirmUndo ? <div className="scan-notice">
      <p>Deshacer el último movimiento dejará una corrección en el historial.</p>
      <div className="scan-actions">
        <button className="industrial-button industrial-secondary" onClick={() => setConfirmUndo(false)}>Cancelar</button>
        <button className="industrial-button industrial-warning" disabled={scanner.pending || scanner.unconfirmed}
          onClick={() => {
            scanner.pause();
            void scanner.record(last.item, { action: 'undo', quantity: 0, expectedReceived: last.item.received_boxes, reversesEventId: last.id });
            setConfirmUndo(false);
          }}>Confirmar deshacer</button>
      </div>
    </div> : <button className="industrial-button industrial-secondary" disabled={scanner.pending || scanner.unconfirmed}
      onClick={() => setConfirmUndo(true)}>Deshacer último movimiento</button>)}
    {scanner.history.length ? <ul>{scanner.history.map(entry => <li key={entry.id}>
      <span>{entry.item.product_name}<small>{entry.time} · {entry.item.code_original}</small></span>
      <strong>{entry.delta > 0 ? '+' : ''}{entry.delta}</strong>
    </li>)}</ul> : <p>Todavía no hay movimientos en esta sesión.</p>}
  </div>;
}
