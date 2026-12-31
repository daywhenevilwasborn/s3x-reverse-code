import { CORE_WASM } from './s3x-core.wasm';

// the main process's lib has no DOM types: the little of WebAssembly the core needs, declared here
interface WasmMemory {
  readonly buffer: ArrayBuffer;
}
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (module: object, imports: object) => { exports: unknown };
};

/**
 * The Rust computing core (native/s3x-core), as WebAssembly in the main process. Loaded once, on first use;
 * if it cannot load (a broken build), `core()` returns null and every caller keeps its TypeScript path — the core makes
 * things faster, never different. Set S3X_CORE=off to force the TypeScript path (tests compare the two).
 */

export interface CoreExports {
  memory: WasmMemory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  out_ptr(): number;
  version(): number;
  pulse_load(stories: number, storiesLen: number, candles: number, candlesLen: number): number;
  pulse_flat(strat: number, from: number, to: number, solUsd: number, fee: number, haircut: number, prio: number): number;
  pulse_clear(): void;
  /** the lead value model; optional: an older core without it leaves the TypeScript path */
  value_fit?(x: number, xLen: number, y: number, yLen: number, cols: number, l2: number, iters: number, lr: number, posWeight: number): number;
  value_score?(w: number, wLen: number, x: number, xLen: number, cols: number): number;
  /** the crypto lab's simulator; optional: an older core without it leaves the TypeScript path */
  crypto_load?(data: number, len: number, btc: number): number;
  crypto_sim?(genome: number, from: number, hour: number, costPct: number): number;
  crypto_clear?(): void;
  /** the world lists of «Разведка» (geo.rs) */
  geo_begin?(slot: number, lat: number, lon: number, weight: number, watts: number): number;
  geo_feed?(slot: number, p: number, n: number, len: number, base: number): number;
  geo_end?(slot: number): number;
  geo_drop?(slot: number): void;
  geo_view?(slot: number, west: number, south: number, east: number, north: number, level: number, each: number): number;
  /** light street tiles (tile.rs): bytes of the answer, or -1 */
  tile_slim?(p: number, n: number, tileLen: number, specLen: number): number;
  /** satellites (sky.rs) */
  sky_load?(p: number, n: number): number;
  sky_at?(ms: number): number;
  sky_path?(i: number, from: number, step: number, n: number): number;
}

const ABI = 1;
let loaded: CoreExports | null | undefined;

export function core(): CoreExports | null {
  if (process.env.S3X_CORE === 'off') return null;
  if (loaded !== undefined) return loaded;
  try {
    const module = new WebAssembly.Module(Buffer.from(CORE_WASM, 'base64'));
    const x = new WebAssembly.Instance(module, {}).exports as unknown as CoreExports;
    loaded = x.version() === ABI ? x : null;
  } catch {
    loaded = null;
  }
  return loaded;
}


/** Copy numbers into a fresh core buffer; the pointer is handed to a call that takes it. */
export function put(x: CoreExports, data: Float64Array | number[]): number {
  const p = x.alloc(data.length);
  new Float64Array(x.memory.buffer, p, Math.max(1, data.length)).set(data);
  return p;
}

/** Copy pieces of bytes, one after another, into a fresh core buffer: its pointer and its size in numbers. */
export function putBytes(x: CoreExports, ...parts: Uint8Array[]): [p: number, n: number] {
  const n = Math.max(1, Math.ceil(parts.reduce((sum, b) => sum + b.length, 0) / 8));
  const p = x.alloc(n);
  let at = p;
  for (const b of parts) {
    new Uint8Array(x.memory.buffer, at, b.length).set(b);
    at += b.length;
  }
  return [p, n];
}

/** The last call's result as bytes, copied out. */
export const outBytes = (x: CoreExports, len: number): Uint8Array => new Uint8Array(x.memory.buffer, x.out_ptr(), len).slice();

/** The last call's `n` results, copied out (the core's memory may move on the next call). */
export function out(x: CoreExports, n: number): number[] {
  return n ? Array.from(new Float64Array(x.memory.buffer, x.out_ptr(), n)) : [];
}

/** Where each heavy calculation ran since the start: on the core or on its TypeScript twin (the Cardinal's map, «Ядро Rust»). */
const used = new Map<string, { core: number; ts: number }>();

/** One calculation of `task` done, on the core or not. Cheap: a counter. */
export function noteCompute(task: string, onCore: boolean): void {
  const u = used.get(task) ?? { core: 0, ts: 0 };
  if (onCore) u.core += 1;
  else u.ts += 1;
  used.set(task, u);
}

export function computeUse(): { task: string; core: number; ts: number }[] {
  return [...used].map(([task, u]) => ({ task, ...u })).sort((a, b) => a.task.localeCompare(b.task));
}

/** For tests: the counters from zero. */
export function resetComputeUse(): void {
  used.clear();
}
