'use client';

import { useRef, useState } from 'react';
import { registerBoxReception } from '../actions';
import type { ReceptionCommand, RegisterBoxReceptionResult } from '@/types';

export function useReceptionWrite() {
  const busy = useRef(false);
  const blocked = useRef<ReceptionCommand | null>(null);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);

  async function perform(command: ReceptionCommand): Promise<RegisterBoxReceptionResult> {
    busy.current = true;
    setPending(true);
    try {
      const result = await registerBoxReception(command);
      blocked.current = result.uncertain ? command : null;
      return result;
    } catch {
      blocked.current = command;
      return { success: false, uncertain: true, error: 'Se perdió la confirmación. Resuelve el movimiento pendiente.' };
    } finally {
      setUnconfirmed(Boolean(blocked.current));
      setPending(false);
      busy.current = false;
    }
  }

  return {
    pending, unconfirmed,
    locked: () => busy.current || blocked.current !== null,
    submit: (command: Omit<ReceptionCommand, 'requestId'>) =>
      busy.current || blocked.current ? undefined : perform({ ...command, requestId: crypto.randomUUID() }),
    resolve: () => busy.current || !blocked.current ? undefined : perform(blocked.current),
  };
}
