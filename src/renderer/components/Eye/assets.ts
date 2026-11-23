import alert from '../../assets/eye/alert.webp?inline';
import closed from '../../assets/eye/closed.webp?inline';
import height from '../../assets/eye/height.png?inline';
import half from '../../assets/eye/half.webp?inline';
import open from '../../assets/eye/open.webp?inline';
import type { EyeFrame } from './eye-machine';

/**
 * The pair of chrome eyes: four aligned frames (same crop, alpha) and a depth map. Inlined as data
 * URLs on purpose: WebGL may only sample same-origin images, and the packaged app is loaded from
 * file://, where every file is its own origin.
 */
export const EYE_FRAME_URLS: Record<EyeFrame, string> = { open, half, closed, alert };
export const EYE_HEIGHT_URL = height;
/** Source size of every frame (px): the pair of eyes, side by side. */
export const EYE_ASPECT = 1385 / 617;
