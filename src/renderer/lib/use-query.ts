import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeskError } from '@shared/ipc';
import { onDeskEvent } from './events';
import { useLatest } from './use-latest';

export interface QueryState<T> {
  data: T | undefined;
  error: DeskError | Error | null;
  loading: boolean;
  reload: () => void;
}

/**
 * Loads data through IPC and reloads it whenever the main process reports a change in one of the
 * `refreshOn` namespaces (mutations broadcast `data:changed`). Stale responses are ignored.
 */
export function useQuery<T>(fetcher: () => Promise<T>, deps: readonly unknown[], refreshOn: readonly string[] = []): QueryState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<DeskError | Error | null>(null);
  const [loading, setLoading] = useState(true);
  const fetcherRef = useLatest(fetcher);
  const seq = useRef(0);

  // New deps mean a new request: show it as loading in the same render, not one frame later.
  const [seenDeps, setSeenDeps] = useState(deps);
  if (!sameDeps(seenDeps, deps)) {
    setSeenDeps(deps);
    setLoading(true);
  }

  const fetchNow = useCallback(() => {
    const id = ++seq.current;
    fetcherRef
      .current()
      .then((value) => {
        if (id !== seq.current) return;
        setData(value);
        setError(null);
      })
      .catch((e: unknown) => {
        if (id !== seq.current) return;
        setError(e instanceof Error ? e : new Error(String(e)));
      })
      .finally(() => {
        if (id === seq.current) setLoading(false);
      });
  }, [fetcherRef]);

  const load = useCallback(() => {
    setLoading(true);
    fetchNow();
  }, [fetchNow]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller owns the dependency list, as with useEffect itself
  useEffect(fetchNow, deps);

  const refreshKey = refreshOn.join('|');
  useEffect(() => {
    if (!refreshKey) return;
    const namespaces = new Set(refreshKey.split('|'));
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onDeskEvent((event) => {
      if (event.type !== 'data:changed' || !(namespaces.has(event.namespace) || namespaces.has('*'))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, 60);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [refreshKey, load]);

  return { data, error, loading, reload: load };
}

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}
