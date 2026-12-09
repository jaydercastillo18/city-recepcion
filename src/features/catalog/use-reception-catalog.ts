'use client';

import { useEffect, useState } from 'react';
import type { CatalogProjection } from './catalog';
import { getReceptionCatalog } from './actions';

function cache(key: string, projection?: CatalogProjection): Promise<CatalogProjection | undefined> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open('city-reception', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('catalog-projections');
    opening.onblocked = () => reject(new Error('Índice local ocupado'));
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const transaction = db.transaction('catalog-projections', projection ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('catalog-projections');
      // One copy per authenticated user and shipment. The revision is checked before use.
      const request = projection ? store.put(projection, key) : store.get(key);
      transaction.oncomplete = () => { db.close(); resolve(projection ?? request.result); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}

export function useReceptionCatalog(shipmentId: string, userId?: string, revision?: string | null) {
  const key = userId ? `${userId}:${shipmentId}` : undefined;
  const [entry, setEntry] = useState<{ key: string; requested: string | null | undefined; projection: CatalogProjection | null }>();
  const ready = !key || (entry?.key === key && entry.requested === revision);

  useEffect(() => {
    if (!key) return;
    let active = true;
    void (async () => {
      const stored = revision ? await cache(key).catch(() => undefined) : undefined;
      const projection = stored?.revision === revision && stored ? stored : await getReceptionCatalog(shipmentId).catch(() => null);
      if (!active) return;
      setEntry({ key, requested: revision, projection });
      if (projection && projection !== stored) void cache(key, projection).catch(() => {});
    })();
    return () => { active = false; };
  }, [key, revision, shipmentId]);

  return {
    ready,
    available: !key || Boolean(ready && entry?.projection),
    aliases: ready ? entry?.projection?.aliases : undefined,
    refresh: async () => {
      if (!key) return false;
      const projection = await getReceptionCatalog(shipmentId).catch(() => null);
      setEntry({ key, requested: revision, projection });
      if (projection) void cache(key, projection).catch(() => {});
      return Boolean(projection);
    },
  };
}
