/** What a layer canvas needs to read from the scrolling box it covers (see PlateLayer in live-plate.ts). */
export interface CoverBox {
  readonly clientWidth: number;
  readonly scrollHeight: number;
}

/**
 * The size of a canvas that covers everything a scrolling box holds: as wide as the box shows (the menu never
 * scrolls sideways) and as tall as its content, so plates scroll together with their sections.
 *
 * The canvas sits inside the box, so it counts towards the box's own scroll size. Read with the canvas in place, the
 * size could only keep whatever the canvas already had: a fresh canvas is 300 px wide by default, and the 211 px menu
 * got a sideways scrollbar from it (26.11). So the canvas is folded away while the box is read.
 */
export function coverSize(box: CoverBox, canvas: { style: { width: string; height: string } }): { w: number; h: number } {
  canvas.style.width = '0px';
  canvas.style.height = '0px';
  return { w: box.clientWidth, h: box.scrollHeight };
}
