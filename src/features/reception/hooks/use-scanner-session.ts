'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useScannerCamera } from './use-scanner-camera';
import type { ReceptionCommand, ShipmentItem } from '@/types';
import { boxDifference } from '@/lib/reception';
import { useReceptionCatalog } from '@/features/catalog/use-reception-catalog';
import { createShipmentScanIndex } from '@/features/catalog/scan-match';
import { ScannerGate } from '../scanner-gate';
import { useReceptionWrite } from './use-reception-write';

type Feedback = {
  kind: 'unknown' | 'ambiguous' | 'catalog' | 'fraction' | 'complete' | 'error' | 'connection';
  message: string;
  candidates?: readonly ShipmentItem[];
};
type ItemUpdate = Partial<ShipmentItem> & { id: string };
type HistoryEntry = { id: string; item: ShipmentItem; delta: number; time: string; canUndo: boolean };

export interface ScannerOptions {
  shipmentId: string;
  items: ShipmentItem[];
  onUpdate: (item: ItemUpdate) => void;
  onSelect?: (id: string) => void;
  enabled: boolean;
  suspended?: boolean;
  userId?: string;
  catalogRevision?: string | null;
}

export function useScannerSession({ shipmentId, items, onUpdate, onSelect, enabled, suspended = false, userId, catalogRevision }: ScannerOptions) {
  const catalog = useReceptionCatalog(shipmentId, userId, catalogRevision);
  const find = useMemo(() => createShipmentScanIndex(items, catalog.aliases), [items, catalog.aliases]);
  const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const gate = useRef(new ScannerGate());
  const audio = useRef<AudioContext | null>(null);
  const inFlightItem = useRef<ShipmentItem | null>(null);
  const ocrBusy = useRef(false);
  const manualOpen = useRef(false);
  const write = useReceptionWrite(userId ? `city-reception:${userId}:${shipmentId}` : undefined);
  const [ocrPending, setOcrPending] = useState(false);
  const [paused, setPaused] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [cameraLabel, setCameraLabel] = useState('');
  const [writtenLabel, setWrittenLabel] = useState('');
  const selected = byId.get(selectedId || write.unconfirmedItemId || '');

  function unlockAudio() {
    try {
      if (!audio.current && window.AudioContext) audio.current = new AudioContext();
      if (audio.current?.state === 'suspended') void audio.current.resume().catch(() => {});
    } catch { /* Audio is optional on browsers with gesture restrictions. */ }
  }

  useEffect(() => {
    window.addEventListener('pointerdown', unlockAudio, { passive: true });
    window.addEventListener('keydown', unlockAudio);
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
      void audio.current?.close().catch(() => {});
      audio.current = null;
    };
  }, []);

  function confirmSound() {
    const context = audio.current;
    if (context?.state === 'running') {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.1, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.16);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.16);
    }
    navigator.vibrate?.(60);
  }

  function pause() {
    gate.current.pause();
    setPaused(true);
  }

  function resume() {
    gate.current.resume();
    setPaused(false);
  }

  function select(item: ShipmentItem) {
    pause();
    setSelectedId(item.id);
    setFeedback(null);
    onSelect?.(item.id);
  }

  async function record(item: ShipmentItem, change?: Pick<ReceptionCommand, 'action' | 'quantity' | 'allowExcess' | 'expectedReceived' | 'notes' | 'reversesEventId'>, fromCamera = false) {
    if (ocrBusy.current) return;
    if (change && typeof navigator !== 'undefined' && !navigator.onLine) {
      pause();
      setSelectedId(item.id);
      setFeedback({ kind: 'connection', message: 'Sin conexión. Recupera la red antes de guardar.' });
      return;
    }
    const operation = change
      ? write.submit({ ...change, itemId: item.id, shipmentId })
      : write.resolve();
    if (!operation) return;
    gate.current.hold(item.id);
    inFlightItem.current = item;
    const result = await operation;
    if (result.new_quantity !== undefined && result.status) {
      onUpdate({ id: item.id, received_boxes: result.new_quantity, status: result.status, updated_at: result.updated_at });
    }
    if (!result.success || !result.event_id || result.new_quantity === undefined) {
      pause();
      setSelectedId(item.id);
      setFeedback({ kind: result.uncertain ? 'connection' : 'error', message: result.error ?? 'No se pudo confirmar la recepción.' });
      return;
    }

    try { confirmSound(); } catch { /* Device feedback cannot alter a confirmed write. */ }
    const delta = result.delta ?? 0;
    setHistory(previous => [{
      id: result.event_id!,
      item: { ...item, received_boxes: result.new_quantity!, status: result.status! },
      delta,
      canUndo: result.action === 'receive' && delta > 0,
      time: new Date().toLocaleTimeString('es-PE'),
    }, ...previous].slice(0, 50));
    setWrittenLabel((result.delta ?? 0) > 0 ? item.id : '');
    setSelectedId('');
    setFeedback(null);
    if (!fromCamera) resume();
  }

  function accept(code: string, fromCamera: boolean, keyboardAutomatic = false) {
    if (ocrBusy.current || write.locked() || (fromCamera && (suspended || manualOpen.current))) return;
    const { normalized, candidates: matches, ambiguous, auto } = find(code);
    if (!normalized) return;
    const item = !ambiguous && matches.length === 1 ? matches[0] : null;
    if (fromCamera) {
      const label = item?.id ?? normalized;
      if (!gate.current.accept(label, false)) return;
      setCameraLabel(label);
      setWrittenLabel('');
    } else {
      setCameraLabel('');
      setWrittenLabel('');
    }
    if (!item) {
      pause();
      setSelectedId('');
      setFeedback(matches.length
        ? { kind: 'ambiguous', message: 'Este código identifica varios productos. Elige el correcto.', candidates: matches }
        : { kind: 'unknown', message: code });
      return;
    }
    const autoRegister = ((fromCamera && automatic) || keyboardAutomatic) && catalog.available && auto;
    if (autoRegister && boxDifference(item.expected_boxes, item.received_boxes) >= 1) {
      void record(item, { action: 'receive', quantity: 1, notes: fromCamera ? 'Escaneo de caja' : 'Lectura por teclado' }, fromCamera);
    } else {
      select(item);
      if (autoRegister) {
        const remaining = boxDifference(item.expected_boxes, item.received_boxes);
        setFeedback(remaining > 0
          ? { kind: 'fraction', message: `Quedan ${remaining} cajas. Confirma la cantidad.` }
          : { kind: 'complete', message: 'Este producto ya está completo. Verifica la caja.' });
      } else if (!auto && fromCamera) {
        setFeedback({ kind: 'catalog', message: 'Producto identificado. Confirma cuántas cajas estás recibiendo.' });
      }
    }
  }

  const [videoRef, cameraControls] = useScannerCamera(enabled && catalog.ready, code => accept(code, true));

  async function readText() {
    const video = videoRef.current;
    if (write.locked() || ocrBusy.current || !video?.videoWidth) return;
    pause();
    ocrBusy.current = true;
    setOcrPending(true);
    setSelectedId('');
    let worker: Awaited<ReturnType<typeof import('tesseract.js').createWorker>> | undefined;
    try {
      const frame = document.createElement('canvas');
      frame.width = video.videoWidth;
      frame.height = video.videoHeight;
      frame.getContext('2d')?.drawImage(video, 0, 0);
      const { createWorker } = await import('tesseract.js');
      worker = await createWorker('eng');
      const { data } = await worker.recognize(frame);
      const tokens = data.text.split(/\r?\n|\s+/).concat(data.text.split(/\r?\n/));
      const candidates = [...new Set(tokens.flatMap(token => find(token).candidates))];
      if (candidates.length === 1) select(candidates[0]);
      else setFeedback(candidates.length
        ? { kind: 'ambiguous', message: 'OCR encontró varios productos. Elige el correcto.', candidates }
        : { kind: 'error', message: 'OCR no encontró un código. Puedes ingresarlo manualmente.' });
    } catch {
      setFeedback({ kind: 'error', message: 'No se pudo leer la imagen con OCR.' });
    } finally {
      await worker?.terminate().catch(() => {});
      ocrBusy.current = false;
      setOcrPending(false);
    }
  }

  const confirmedItem = cameraLabel && writtenLabel === cameraLabel ? byId.get(cameraLabel) : undefined;
  const canRearm = Boolean(confirmedItem && boxDifference(confirmedItem.expected_boxes, confirmedItem.received_boxes) > 0);

  return [videoRef, {
    ...cameraControls, paused, automatic, pending: write.pending || ocrPending, saving: write.pending, ocrPending,
    unconfirmed: write.unconfirmed, feedback, selected, history, pause, resume, setAutomatic, select, record, readText,
    canRearm, suspended, catalogReady: catalog.ready, catalogAvailable: catalog.available, refreshCatalog: catalog.refresh,
    blockCameraInput: (blocked: boolean) => { manualOpen.current = blocked; },
    manual: (code: string, automatic = false) => accept(code.trim(), false, automatic),
    clearReview: () => {
      if (write.locked() || ocrBusy.current) return;
      setSelectedId('');
      setFeedback(null);
      resume();
    },
    nextLabel: () => {
      if (write.locked() || !canRearm) return;
      gate.current.nextLabel();
      setPaused(false);
      setCameraLabel('');
      setWrittenLabel('');
    },
    resolve: () => {
      const item = byId.get(write.unconfirmedItemId ?? '') ?? inFlightItem.current;
      if (item) void record(item);
    },
  }] as const;
}
