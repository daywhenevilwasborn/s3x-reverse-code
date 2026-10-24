/**
 * Where the Eye looks. A target (the hovered / selected node or the latest event) wins and the
 * turn is strong: yaw up to ~0.85 rad, pitch up to ~0.5 rad. Without a target the eye wanders:
 * a new place every 2–4.5 s, slightly pulled by the pointer. Pure and frame-rate independent.
 *
 * Gaze coordinates are normalised screen directions: x -1 (left) … 1 (right), y -1 (up) … 1 (down).
 */
export interface Gaze {
  x: number;
  y: number;
}

export interface AttentionState {
  /** smoothed gaze */
  x: number;
  y: number;
  /** wander target and how long it is held */
  wanderX: number;
  wanderY: number;
  hold: number;
}

export const MAX_YAW = 0.85;
export const MAX_PITCH = 0.5;
export const WANDER_MIN_S = 2;
export const WANDER_SPREAD_S = 2.5;
const FOLLOW_RATE = 3.2;

export const clamp1 = (v: number): number => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

export function createAttention(): AttentionState {
  return { x: 0, y: 0, wanderX: 0, wanderY: 0, hold: 0 };
}

export function stepAttention(
  state: AttentionState,
  dt: number,
  input: { target: Gaze | null; pointer?: Gaze; still?: boolean },
  random: () => number = Math.random,
): AttentionState {
  let { wanderX, wanderY, hold } = state;
  let tx: number;
  let ty: number;
  if (input.target) {
    tx = clamp1(input.target.x);
    ty = clamp1(input.target.y);
  } else if (input.still) {
    tx = 0;
    ty = 0;
  } else {
    hold -= dt;
    if (hold <= 0) {
      hold = WANDER_MIN_S + random() * WANDER_SPREAD_S;
      wanderX = (random() * 2 - 1) * 0.7;
      wanderY = (random() * 2 - 1) * 0.5;
    }
    const pointer = input.pointer ?? { x: 0, y: 0 };
    tx = clamp1(wanderX + pointer.x * 0.3);
    ty = clamp1(wanderY * 0.6 + pointer.y * 0.3);
  }
  const k = 1 - Math.exp(-dt * FOLLOW_RATE);
  return { x: state.x + (tx - state.x) * k, y: state.y + (ty - state.y) * k, wanderX, wanderY, hold };
}

/** Rotation of the eye plane for a gaze: positive yaw looks right, positive pitch looks down. */
export function poseOf(state: Pick<AttentionState, 'x' | 'y'>): { yaw: number; pitch: number } {
  return { yaw: state.x * MAX_YAW, pitch: state.y * MAX_PITCH };
}

/**
 * Gaze toward a point on screen as seen from the eye's own position (both in CSS pixels).
 * `reach` = distance (px) at which the turn is at its maximum.
 */
export function gazeToward(eye: { x: number; y: number }, point: { x: number; y: number }, reach: { x: number; y: number }): Gaze {
  return { x: clamp1((point.x - eye.x) / Math.max(1, reach.x)), y: clamp1((point.y - eye.y) / Math.max(1, reach.y)) };
}
