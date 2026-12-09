'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';

type Zoom = { min: number; max: number; step: number };
type Camera = { status: 'preparing' | 'active' | 'hidden' | 'error'; message?: string; torch?: boolean; zoom?: Zoom };
type CameraConstraint = MediaTrackConstraintSet & { torch?: boolean; zoom?: number };

function waitForVideoFrame(video: HTMLVideoElement, signal: AbortSignal) {
  const hasFrame = () => video.videoWidth > 0 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  if (hasFrame()) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (!hasFrame()) return;
      cleanup();
      resolve();
    };
    const cancel = () => { cleanup(); reject(signal.reason); };
    const events = ['loadeddata', 'playing', 'resize'];
    function cleanup() {
      for (const name of events) video.removeEventListener(name, check);
      signal.removeEventListener('abort', cancel);
    }
    if (signal.aborted) { cancel(); return; }
    for (const name of events) video.addEventListener(name, check);
    signal.addEventListener('abort', cancel, { once: true });
    check();
  });
}

export function useScannerCamera(enabled: boolean, onCode: (code: string) => void) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const [camera, setCamera] = useState<Camera>({ status: 'preparing' });
  const [attempt, setAttempt] = useState(0);
  const [torch, setTorch] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [optionError, setOptionError] = useState('');
  const onRead = useEffectEvent(onCode);

  useEffect(() => {
    const video = videoRef.current;
    if (!enabled || !video) return;
    const element = video;
    let stop: (() => void) | undefined;

    function start() {
      stop?.();
      if (document.hidden) {
        setCamera({ status: 'hidden' });
        return;
      }

      let alive = true;
      const startupEvents = new AbortController();
      let stream: MediaStream | undefined;
      let controls: IScannerControls | undefined;
      let watchdog: number | undefined;
      let track: MediaStreamTrack | undefined;
      const startup = window.setTimeout(() => fail('La cámara no entregó imagen. Revisa el permiso y vuelve a intentar.'), 12000);

      function ended() { fail('Se interrumpió la cámara. Puedes abrirla de nuevo.'); }

      stop = () => {
        alive = false;
        startupEvents.abort();
        window.clearTimeout(startup);
        window.clearInterval(watchdog);
        track?.removeEventListener('ended', ended);
        controls?.stop();
        stream?.getTracks().forEach(mediaTrack => mediaTrack.stop());
        if (trackRef.current === track) trackRef.current = null;
        if (stream && element.srcObject === stream) element.srcObject = null;
      };

      function fail(message: string) {
        if (!alive) return;
        stop?.();
        setCamera({ status: 'error', message });
      }

      setCamera({ status: 'preparing' });
      setTorch(false);
      setZoom(null);
      setOptionError('');

      void (async () => {
        if (!navigator.mediaDevices?.getUserMedia) {
          fail('La cámara requiere una conexión HTTPS.');
          return;
        }
        try {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          if (!alive) return;
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 }, height: { ideal: 540 } },
          });
          if (!alive) { stream.getTracks().forEach(mediaTrack => mediaTrack.stop()); return; }
          track = stream.getVideoTracks()[0];
          if (!track) { fail('No se encontró una cámara disponible.'); return; }
          track.addEventListener('ended', ended);
          element.srcObject = stream;
          await element.play();
          if (!alive) return;
          await waitForVideoFrame(element, startupEvents.signal);
          if (!alive) return;

          trackRef.current = track;
          const capabilities = track.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean; zoom?: Zoom }) | undefined;
          const initialZoom = (track.getSettings?.() as (MediaTrackSettings & { zoom?: number }) | undefined)?.zoom;
          const range = capabilities?.zoom;
          setZoom(initialZoom ?? range?.min ?? null);
          setCamera({ status: 'active', torch: capabilities?.torch, zoom: range && range.max > range.min ? range : undefined });
          window.clearTimeout(startup);
          const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 180, delayBetweenScanSuccess: 250 });
          controls = reader.scan(element, result => {
            if (!alive || document.hidden || !result) return;
            const points = result.getResultPoints();
            if (points?.length) {
              const { clientWidth, clientHeight, videoWidth, videoHeight } = element;
              const scale = Math.max(clientWidth / videoWidth, clientHeight / videoHeight);
              const x = points.reduce((sum, point) => sum + point.getX(), 0) / points.length;
              const y = points.reduce((sum, point) => sum + point.getY(), 0) / points.length;
              // Decode the original frame, but disregard labels clipped out of the cover preview.
              if (Math.abs(x - videoWidth / 2) * scale > clientWidth / 2
                || Math.abs(y - videoHeight / 2) * scale > clientHeight / 2) return;
            }
            onRead(result.getText());
          });
          const frames = () => element.getVideoPlaybackQuality?.().totalVideoFrames ?? element.currentTime;
          let frameCount = frames();
          let lastFrame = performance.now();
          watchdog = window.setInterval(() => {
            const currentFrames = frames();
            if (currentFrames !== frameCount) {
              frameCount = currentFrames;
              lastFrame = performance.now();
            } else if (performance.now() - lastFrame >= 4500) {
              fail('La imagen dejó de actualizarse. Vuelve a abrir la cámara.');
            }
          }, 1000);
        } catch (error) {
          fail(error instanceof DOMException && error.name === 'NotAllowedError'
            ? 'Permiso denegado. Habilita la cámara en el navegador o usa un código manual.'
            : 'No se pudo abrir la cámara. Revisa si otra aplicación la está usando.');
        }
      })();
    }

    function onVisibility() { start(); }
    document.addEventListener('visibilitychange', onVisibility);
    // Defer initial state changes until the video is mounted.
    const initial = window.setTimeout(start, 0);
    return () => {
      window.clearTimeout(initial);
      document.removeEventListener('visibilitychange', onVisibility);
      stop?.();
    };
  }, [enabled, attempt]);

  async function applyOption(constraint: CameraConstraint) {
    const track = trackRef.current;
    if (!track) return false;
    try {
      await track.applyConstraints({ advanced: [constraint] });
      setOptionError('');
      return trackRef.current === track;
    } catch {
      if (trackRef.current === track) setOptionError('No se pudo ajustar la cámara.');
      return false;
    }
  }

  return [videoRef, {
    camera, torch, zoom, optionError,
    retry: () => setAttempt(current => current + 1),
    toggleTorch: async () => { if (await applyOption({ torch: !torch })) setTorch(!torch); },
    changeZoom: async (value: number) => { if (await applyOption({ zoom: value })) setZoom(value); },
  }] as const;
}
