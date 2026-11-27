import type { ScoreProject } from '../types/score';
import { CONTENT_H, CONTENT_W, PAGE_NO_H, TITLE_BLOCK_H } from '../print/printLayout';
import { blockSvg, layoutBlocks, makeGeo, type Block, type Geo, type SamulOrder } from './render';
import type { SamulNotation } from './strokes';

/**
 * Samulnori printed score: the editor's blocks flowed onto A4 pages. A passage
 * header or an instrument name never ends a page: it moves to the next page
 * with the row that follows it. In row-by-row order the instruments of one
 * jangdan row are kept together. Gaps at the top of a page are dropped.
 */

export interface SamulPage {
  number: number;
  /** y of each block inside the page's score area. */
  blocks: { b: Block; y: number }[];
}

export function paginateSamul(
  project: ScoreProject,
  order: SamulOrder,
  notation: SamulNotation = 'syllable',
): { geo: Geo; pages: SamulPage[] } {
  const geo = makeGeo(project, CONTENT_W, order, undefined, notation);
  const blocks = layoutBlocks(project, geo, order);
  const pages: SamulPage[] = [];
  let page: SamulPage = { number: 1, blocks: [] };
  let avail = CONTENT_H - TITLE_BLOCK_H;
  let y = 0;
  const newPage = () => {
    pages.push(page);
    page = { number: pages.length + 1, blocks: [] };
    avail = CONTENT_H - PAGE_NO_H;
    y = 0;
  };
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind === 'gap') {
      if (y === 0) continue;
      y += b.h;
      continue;
    }
    // Headers and names keep the following row(s) with them.
    // Row-by-row order: the instruments of one jangdan row stay on one page.
    const groupH = (j: number) => {
      const r = blocks[j];
      let h = r.h;
      if (r.kind === 'row' && r.named && r.first) {
        for (let k = j + 1; k < blocks.length; k++) {
          const n = blocks[k];
          if (n.kind !== 'row' || n.first) break;
          h += n.h;
        }
      }
      return h;
    };
    let need = b.kind === 'row' ? groupH(i) : b.h;
    if (b.kind === 'section' || b.kind === 'name') {
      for (let j = i + 1; j < blocks.length; j++) {
        if (blocks[j].kind === 'row') {
          need += groupH(j);
          break;
        }
        need += blocks[j].h;
      }
    }
    if (y + need > avail && y > 0) newPage();
    page.blocks.push({ b, y });
    y += b.h;
  }
  if (page.blocks.length || !pages.length) pages.push(page);
  return { geo, pages };
}

/** Draws one page's blocks into an absolutely positioned host, starting at `top`. */
export function drawSamulPage(host: HTMLElement, project: ScoreProject, geo: Geo, page: SamulPage, top: number): void {
  host.style.top = `${top}px`;
  host.style.width = `${CONTENT_W}px`;
  for (const { b, y } of page.blocks) {
    const html = blockSvg(project, geo, b);
    if (!html) continue;
    const d = document.createElement('div');
    d.style.position = 'absolute';
    d.style.left = '0';
    d.style.top = `${y}px`;
    d.innerHTML = html;
    host.appendChild(d);
  }
}
