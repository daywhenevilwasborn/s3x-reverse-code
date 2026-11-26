/**
 * The chrome skin's glint: a soft spot of light on a plate that follows the cursor along it. One listener for the
 * whole page writes the cursor's position inside the plate under it to --mx; chrome.css draws the light there.
 */
const PLATES = '.navitem, .btn:not(.btn--primary)';

export function startGlint(): () => void {
  let frame = 0;
  let last: PointerEvent | null = null;
  const apply = () => {
    frame = 0;
    if (!last || !(last.target instanceof Element)) return;
    const plate = last.target.closest<HTMLElement>(PLATES);
    if (!plate) return;
    const r = plate.getBoundingClientRect();
    plate.style.setProperty('--mx', `${Math.round(last.clientX - r.left)}px`);
  };
  const onMove = (e: PointerEvent) => {
    last = e;
    if (!frame) frame = requestAnimationFrame(apply);
  };
  document.addEventListener('pointermove', onMove, { passive: true });
  return () => {
    document.removeEventListener('pointermove', onMove);
    if (frame) cancelAnimationFrame(frame);
  };
}
