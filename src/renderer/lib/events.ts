import { useEffect, useRef } from 'react';
import type { DeskEvent } from '@shared/events';
import { bridgeAvailable } from './api';

type Listener = (event: DeskEvent) => void;
const listeners = new Set<Listener>();
let attached = false;

function attach(): void {
  if (attached || !bridgeAvailable()) return;
  attached = true;
  window.desk.onEvent((event) => {
    for (const listener of listeners) listener(event);
  });
}

export function onDeskEvent(listener: Listener): () => void {
  attach();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Subscribes to main-process events for the lifetime of the component. */
export function useDeskEvent(listener: Listener): void {
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => onDeskEvent((event) => ref.current(event)), []);
}
