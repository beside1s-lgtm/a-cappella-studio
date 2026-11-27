import type { ScoreProject } from '../types/score';
import {
  CONTENT_H,
  CONTENT_W,
  creditLines,
  drawPage,
  layoutScore,
  MARGIN_MM,
  PAGE_H_MM,
  PAGE_NO_H,
  PAGE_W_MM,
  TITLE_BLOCK_H,
} from './printLayout';
import { drawSamulPage, paginateSamul } from '../samulnori/printSamul';
import type { SamulOrder } from '../samulnori/render';
import type { SamulNotation } from '../samulnori/strokes';

/**
 * Printed score: builds A4 pages (15 mm margins) next to the app and opens the
 * browser's print dialog, where "Save as PDF" writes the file. Page margins
 * are drawn by the pages themselves (@page margin 0), so the browser adds no
 * header or footer and every page keeps exactly 1.5 cm on each side.
 */

const ROOT_ID = 'accacord-print-root';
const STYLE_ID = 'accacord-print-style';
const TEXT_FONT = 'Malgun Gothic, Apple SD Gothic Neo, Noto Sans KR, Segoe UI, sans-serif';

const CSS = `
@page { size: A4; margin: 0; }
#${ROOT_ID} { position: absolute; left: -100000px; top: 0; }
#${ROOT_ID} .pp {
  width: ${PAGE_W_MM}mm; height: ${PAGE_H_MM}mm; padding: ${MARGIN_MM}mm; box-sizing: border-box;
  background: #fff; color: #111; overflow: hidden; position: relative; break-after: page; page-break-after: always;
}
#${ROOT_ID} .pp:last-child { break-after: auto; page-break-after: auto; }
#${ROOT_ID} .pc { position: relative; width: ${CONTENT_W}px; height: ${CONTENT_H}px; }
#${ROOT_ID} .ph { position: absolute; left: 0; top: 0; width: 100%; font-family: ${TEXT_FONT}; }
#${ROOT_ID} .pt { text-align: center; font-size: 22pt; font-weight: 700; line-height: 1.2; height: ${TITLE_BLOCK_H - 28}px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#${ROOT_ID} .pcr { display: flex; justify-content: space-between; font-size: 10pt; line-height: 18px; }
#${ROOT_ID} .pn { text-align: right; font-size: 10pt; line-height: ${PAGE_NO_H - 6}px; }
#${ROOT_ID} .ps { position: absolute; left: 0; top: 0; }
#${ROOT_ID} svg { display: block; }
@media print {
  html, body { background: #fff !important; height: auto !important; overflow: visible !important; }
  body > *:not(#${ROOT_ID}) { display: none !important; }
  #${ROOT_ID} { position: static; left: 0; }
}
`;

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function removePrintPages(): void {
  document.getElementById(ROOT_ID)?.remove();
  document.getElementById(STYLE_ID)?.remove();
}

/** Builds the printable pages into the document (off screen) and returns their root. */
export function buildPrintPages(
  project: ScoreProject,
  samulOrder: SamulOrder = 'instrument',
  samulNotation: SamulNotation = 'syllable',
): { root: HTMLElement; pages: number } {
  removePrintPages();
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = el('div', '');
  root.id = ROOT_ID;
  document.body.appendChild(root);

  const credits = creditLines(project);
  const head = (number: number) => {
    const h = el('div', 'ph');
    if (number === 1) {
      h.appendChild(el('div', 'pt', project.title.trim()));
      const cr = el('div', 'pcr');
      cr.appendChild(el('span', '', credits.composer));
      cr.appendChild(el('span', '', credits.arranger));
      h.appendChild(cr);
    } else {
      h.appendChild(el('div', 'pn', String(number)));
    }
    return h;
  };

  if (project.mode === 'samulnori') {
    const { geo, pages } = paginateSamul(project, samulOrder, samulNotation);
    for (const page of pages) {
      const pp = el('div', 'pp');
      const pc = el('div', 'pc');
      pp.appendChild(pc);
      root.appendChild(pp);
      pc.appendChild(head(page.number));
      const host = el('div', 'ps');
      pc.appendChild(host);
      drawSamulPage(host, project, geo, page, page.number === 1 ? TITLE_BLOCK_H : PAGE_NO_H);
    }
    return { root, pages: pages.length };
  }

  const layout = layoutScore(project);
  for (const page of layout.pages) {
    const pp = el('div', 'pp');
    const pc = el('div', 'pc');
    pp.appendChild(pc);
    root.appendChild(pp);
    pc.appendChild(head(page.number));
    const svgHost = el('div', 'ps');
    pc.appendChild(svgHost);
    // Drawn while attached, so VexFlow can measure its glyphs.
    drawPage(svgHost, project, layout, page);
  }
  return { root, pages: layout.pages.length };
}

/** Opens the print dialog for the score; the pages are removed afterwards. */
export async function printScore(
  project: ScoreProject,
  samulOrder: SamulOrder = 'instrument',
  samulNotation: SamulNotation = 'syllable',
): Promise<number> {
  await document.fonts?.ready;
  const { pages } = buildPrintPages(project, samulOrder, samulNotation);
  const oldTitle = document.title;
  // Browsers suggest the document title as the PDF file name.
  document.title = project.title.trim() || oldTitle;
  const done = () => {
    document.title = oldTitle;
    removePrintPages();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  // Give the browser a frame to lay out the new pages before printing.
  await new Promise((r) => requestAnimationFrame(() => r(null)));
  window.print();
  return pages;
}
