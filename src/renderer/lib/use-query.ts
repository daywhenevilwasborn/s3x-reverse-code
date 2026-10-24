import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeskError } from '@shared/ipc';
import { onDeskEvent } from './events';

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
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const seq = useRef(0);

  const load = useCallback(() => {
    const id = ++seq.current;
    setLoading(true);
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
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, deps);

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
