/**
 * Keeps the playing position in the middle of a sideways-scrolled score
 * during playback: called every animation frame with the playhead's screen x.
 * The view stays put at the start (nothing to scroll back to) and at the end
 * (the browser clamps scrollLeft). After the user scrolls by hand (wheel,
 * touch, scrollbar), following waits a moment so they can look around.
 */
export function followPlayhead(view: HTMLElement) {
  let handUntil = 0;
  const hand = () => {
    handUntil = performance.now() + 2500;
  };
  view.addEventListener('wheel', hand, { passive: true });
  view.addEventListener('touchstart', hand, { passive: true });
  view.addEventListener('pointerdown', hand);
  return {
    /** clientX: playhead x on screen; pinned: width of the pinned names at the left of the view. */
    follow(clientX: number, pinned: number) {
      if (performance.now() < handUntil) return;
      const left = view.getBoundingClientRect().left + pinned;
      const centre = left + (view.clientWidth - pinned) / 2;
      const delta = clientX - centre;
      if (Math.abs(delta) >= 1) view.scrollLeft += delta;
    },
    dispose() {
      view.removeEventListener('wheel', hand);
      view.removeEventListener('touchstart', hand);
      view.removeEventListener('pointerdown', hand);
    },
  };
}
