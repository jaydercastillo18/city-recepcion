'use client';

import { useEffect, useRef, useState } from 'react';
import { registerBoxReception } from '../actions';
import type { ReceptionCommand, RegisterBoxReceptionResult } from '@/types';

export function useReceptionWrite(storageKey?: string) {
  const busy = useRef(false);
  const blocked = useRef<ReceptionCommand | null>(null);
  const [pending, setPending] = useState(false);
  const [unconfirmedCommand, setUnconfirmedCommand] = useState<ReceptionCommand | null>(null);

  useEffect(() => {
    if (!storageKey) return;
    queueMicrotask(() => {
      if (busy.current || blocked.current) return;
      try {
        const value = sessionStorage.getItem(storageKey);
        if (!value) return;
        const command = JSON.parse(value) as ReceptionCommand;
        if (typeof command.requestId !== 'string' || typeof command.itemId !== 'string') return;
        blocked.current = command;
        setUnconfirmedCommand(command);
      } catch { /* Storage is optional on restricted browsers. */ }
    });
  }, [storageKey]);

  function remember(command: ReceptionCommand | null) {
    if (!storageKey) return;
    try {
      if (command) sessionStorage.setItem(storageKey, JSON.stringify(command));
      else sessionStorage.removeItem(storageKey);
    } catch { /* The in-memory lock still protects the current session. */ }
  }

  async function perform(command: ReceptionCommand): Promise<RegisterBoxReceptionResult> {
    busy.current = true;
    setPending(true);
    remember(command);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const confirmation = new Promise<RegisterBoxReceptionResult>(resolve => {
        timeout = setTimeout(() => resolve({
          success: false, uncertain: true, error: 'La confirmación tardó demasiado. Resuelve el mismo movimiento.',
        }), 15000);
      });
      const result = await Promise.race([registerBoxReception(command), confirmation]);
      blocked.current = result.uncertain ? command : null;
      return result;
    } catch {
      blocked.current = command;
      return { success: false, uncertain: true, error: 'Se perdió la confirmación. Resuelve el movimiento pendiente.' };
    } finally {
      clearTimeout(timeout);
      remember(blocked.current);
      setUnconfirmedCommand(blocked.current);
      setPending(false);
      busy.current = false;
    }
  }

  return {
    pending, unconfirmed: unconfirmedCommand !== null, unconfirmedItemId: unconfirmedCommand?.itemId,
    locked: () => busy.current || blocked.current !== null,
    submit: (command: Omit<ReceptionCommand, 'requestId'>) =>
      busy.current || blocked.current ? undefined : perform({ ...command, requestId: crypto.randomUUID() }),
    resolve: () => busy.current || !blocked.current ? undefined : perform(blocked.current),
  };
}
