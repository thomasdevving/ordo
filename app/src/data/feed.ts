/**
 * Read-only indexer feeds the game page polls: scores, game stats, price
 * history and settlement. A 404 means "nothing for this pool", not an error.
 */
import { useEffect, useState } from "react";
import { INDEXER_URL } from "../config";

export interface Feed<T> {
  data: T | null;
  error: string | null;
  /** True until the first answer (or failure) arrives. */
  loading: boolean;
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T | null> {
  const res = await fetch(`${INDEXER_URL}${path}`, { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Loads `path`, then again every `everyMs` while mounted (and only while the tab is visible). */
export function useFeed<T>(path: string | null, everyMs: number | null): Feed<T> {
  const [state, setState] = useState<Feed<T> & { path: string | null }>({ data: null, error: null, loading: !!path, path });
  const [tick, setTick] = useState(0);
  const current = state.path === path ? state : { data: null, error: null, loading: !!path, path };

  useEffect(() => {
    if (!path) return;
    const ctl = new AbortController();
    getJson<T>(path, ctl.signal)
      .then((data) => setState({ data, error: null, loading: false, path }))
      .catch((e) => {
        if (ctl.signal.aborted) return;
        // Keep the last good answer through a failed refresh.
        setState((s) => ({ data: s.path === path ? s.data : null, error: e instanceof Error ? e.message : String(e), loading: false, path }));
      });
    return () => ctl.abort();
  }, [path, tick]);

  useEffect(() => {
    if (!path || !everyMs) return;
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") setTick((n) => n + 1);
    }, everyMs);
    return () => window.clearInterval(t);
  }, [path, everyMs]);

  return { data: current.data, error: current.error, loading: current.loading };
}
