'use client';

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';
import type { ReceptionCommand, ShipmentItem } from '@/types';
import { boxDifference, createReceptionIndex } from '@/lib/reception';
import { normalizeCode } from '@/lib/search/normalize';
import { ScannerGate } from '../scanner-gate';
import { useReceptionWrite } from './use-reception-write';

type Feedback = { message: string; error?: boolean; candidates?: readonly ShipmentItem[] };
type ItemUpdate = Partial<ShipmentItem> & { id: string };
type HistoryEntry = { id: string; item: ShipmentItem; delta: number; time: string; canUndo: boolean };

export interface ScannerOptions {
  shipmentId: string;
  items: ShipmentItem[];
  onUpdate: (item: ItemUpdate) => void;
  onSelect?: (id: string) => void;
  enabled: boolean;
}

export function useScannerSession({ shipmentId, items, onUpdate, onSelect, enabled }: ScannerOptions) {
  const index = useMemo(() => createReceptionIndex(items), [items]);
  const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const gate = useRef(new ScannerGate());
  const videoRef = useRef<HTMLVideoElement>(null);
  const controls = useRef<IScannerControls | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const inFlightItem = useRef<ShipmentItem | null>(null);
  const ocrBusy = useRef(false);
  const write = useReceptionWrite();
  const [ocrPending, setOcrPending] = useState(false);
  const [camera, setCamera] = useState({ ready: false, error: '', torch: false });
  const [torch, setTorch] = useState(false);
  const [paused, setPaused] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const selected = byId.get(selectedId);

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
      setFeedback({ message: result.error ?? 'No se pudo confirmar la recepción.', error: true });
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
    setSelectedId('');
    setFeedback(null);
    if (!fromCamera) resume();
  }

  function accept(code: string, fromCamera: boolean, keyboardAutomatic = false) {
    const normalized = normalizeCode(code);
    if (!normalized || ocrBusy.current || write.locked()) return;
    const matches = index.matchNormalized(normalized);
    const item = matches.length === 1 ? matches[0] : null;
    if (fromCamera && !gate.current.accept(item?.id ?? normalized, false)) return;
    if (!item) {
      pause();
      setSelectedId('');
      setFeedback(matches.length
        ? { message: 'Código compartido. Elige el producto.', candidates: matches }
        : { message: `Código sin coincidencia: ${code}`, error: true });
      return;
    }
    const autoRegister = (fromCamera && automatic) || keyboardAutomatic;
    if (autoRegister && boxDifference(item.expected_boxes, item.received_boxes) >= 1) {
      void record(item, { action: 'receive', quantity: 1, notes: fromCamera ? 'Escaneo de caja' : 'Lectura por teclado' }, fromCamera);
    } else {
      select(item);
      if (autoRegister) setFeedback({ message: 'Queda menos de una caja pendiente. Selecciona la cantidad.' });
    }
  }

  const onCameraCode = useEffectEvent((code: string) => accept(code, true));

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let session: IScannerControls | undefined;
    const video = videoRef.current;
    if (!video) return;

    async function start(element: HTMLVideoElement) {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamera({ ready: false, torch: false, error: 'La cámara requiere HTTPS. También puedes ingresar el código.' });
        return;
      }
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        if (cancelled) return;
        const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 180, delayBetweenScanSuccess: 250 });
        session = await reader.decodeFromConstraints({
          audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 }, height: { ideal: 540 } },
        }, element, result => {
          if (!cancelled && !document.hidden && result) onCameraCode(result.getText());
        });
        if (cancelled) {
          session.stop();
          return;
        }
        controls.current = session;
        setCamera({ ready: true, torch: Boolean(session.switchTorch), error: '' });
      } catch (error) {
        if (cancelled) return;
        setCamera({ ready: false, torch: false, error: error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Permiso de cámara denegado. Ingresa el código o usa una pistola lectora.'
          : 'No se pudo abrir la cámara. Ingresa el código o usa una pistola lectora.' });
      }
    }

    function onVisibility() {
      if (document.hidden) pause();
    }
    document.addEventListener('visibilitychange', onVisibility);
    void start(video);
    return () => {
      cancelled = true;
      controls.current = null;
      session?.stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled]);

  async function toggleTorch() {
    try {
      await controls.current?.switchTorch?.(!torch);
      setTorch(!torch);
    } catch {
      setFeedback({ message: 'No se pudo cambiar la linterna.', error: true });
    }
  }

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
      const candidates = [...new Set(tokens.flatMap(token => index.match(token)))];
      if (candidates.length === 1) select(candidates[0]);
      else setFeedback(candidates.length
        ? { message: 'OCR encontró varios productos. Elige el correcto.', candidates }
        : { message: 'OCR no encontró un código. Ingresa el código manualmente.', error: true });
    } catch {
      setFeedback({ message: 'No se pudo leer la imagen con OCR.', error: true });
    } finally {
      await worker?.terminate().catch(() => {});
      ocrBusy.current = false;
      setOcrPending(false);
    }
  }

  return [videoRef, {
    camera, torch, toggleTorch, paused, automatic, pending: write.pending || ocrPending,
    unconfirmed: write.unconfirmed, feedback, selected, history, pause, resume, setAutomatic, select, record, readText,
    manual: (code: string, automatic = false) => accept(code.trim(), false, automatic),
    nextLabel: () => { if (!write.locked()) { gate.current.nextLabel(); setPaused(false); setSelectedId(''); } },
    resolve: () => { if (inFlightItem.current) void record(inFlightItem.current); },
  }] as const;
}
