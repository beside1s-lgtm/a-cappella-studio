import { useEffect, useRef } from 'react';
import { useMixer } from '../../store/mixerStore';
import { engine } from '../../audio/engine';
import { columnRegistry, xForTick } from './columnRegistry';
import { followPlayhead } from './followPlayhead';

const RUNNING = new Set(['countIn', 'playing', 'recording']);

/**
 * Playback line over the score. Positioned directly in the DOM from a
 * requestAnimationFrame loop on the engine clock, so playback never re-renders
 * the score or any React tree.
 */
export function Playhead({ containerRef, pinnedLeft = 0 }: { containerRef: React.RefObject<HTMLDivElement | null>; pinnedLeft?: number }) {
  // Also shown while paused, at the paused position.
  const running = useMixer((s) => RUNNING.has(s.transport) || (s.transport === 'stopped' && s.pausedSec !== null));
  const recording = useMixer((s) => s.transport === 'recording' || s.transport === 'countIn');
  const lineRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(pinnedLeft);
  pinned.current = pinnedLeft;

  useEffect(() => {
    if (!running) return;
    let raf = 0;
    let lastMeasure = -1;
    const scroller = containerRef.current?.parentElement;
    const follower = scroller ? followPlayhead(scroller) : null;
    const step = () => {
      const line = lineRef.current;
      const box = containerRef.current;
      const pos = engine.getPlayhead();
      if (line && box && pos) {
        const entry = columnRegistry.get(pos.measureIndex);
        if (entry) {
          const r = entry.el.getBoundingClientRect();
          const b = box.getBoundingClientRect();
          const x = r.left - b.left + xForTick(entry.marks, pos.tick) * entry.scale;
          line.style.transform = `translate(${x}px, ${r.top - b.top}px)`;
          line.style.height = `${r.height}px`;
          line.style.display = 'block';
          // Keep the playing note in the middle of the view.
          follower?.follow(b.left + x, pinned.current);
        } else {
          line.style.display = 'none';
        }
        if (pos.measureIndex !== lastMeasure) {
          lastMeasure = pos.measureIndex;
          // A bar not drawn yet (far out of view, e.g. after a jump): bring it in so it is drawn.
          const slot = box.querySelector<HTMLElement>(`[data-measure="${pos.measureIndex}"]`);
          const view = box.parentElement;
          if (slot && view) {
            const s = slot.getBoundingClientRect();
            const v = view.getBoundingClientRect();
            if (!entry && (s.right > v.right - 24 || s.left < v.left)) {
              slot.scrollIntoView({ inline: 'start', block: 'nearest', behavior: 'smooth' });
            }
          }
        }
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      follower?.dispose();
      if (lineRef.current) lineRef.current.style.display = 'none';
    };
  }, [running, containerRef]);

  return (
    <div
      ref={lineRef}
      aria-hidden="true"
      className={`pointer-events-none absolute left-0 top-0 z-10 w-0.5 ${recording ? 'bg-red-500' : 'bg-emerald-500'}`}
      style={{ display: 'none', willChange: 'transform' }}
    />
  );
}
