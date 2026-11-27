import type { ClefType, DurationValue, Pitch, ScoreProject, Step } from '../types/score';
import { eventTicks, KEY_FIFTHS, measureCapacity, pitchToMidi } from '../lib/music';
import { buildTimeline } from '../audio/timeline';
import { readZip } from './zip';
import { keyFromFifths, normaliseTimeSignature, type ImportedNote, type ImportedScore, type ImportedVoice } from './scoreBuild';
import { t as tr } from '../i18n';
import { instrumentOf } from '../lib/instruments';

/**
 * MusicXML 3.1 (score-partwise) export and import.
 * divisions = 96, the editor's own tick grid, so durations map 1:1.
 * Pitches are written as sounding pitch; the tenor clef is G2 with
 * clef-octave-change -1, which is how notation programs exchange it.
 * Lyrics ending in "-" (the editor's hyphen convention) map to syllabic
 * begin / middle.
 */

const TYPE: Record<DurationValue, string> = { w: 'whole', h: 'half', q: 'quarter', '8': 'eighth', '16': '16th', '32': '32nd' };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function clefXml(clef: ClefType): string {
  switch (clef) {
    case 'bass':
      return '<clef><sign>F</sign><line>4</line></clef>';
    case 'treble_8vb':
      return '<clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>';
    case 'alto':
      return '<clef><sign>C</sign><line>3</line></clef>';
    case 'bass_8vb':
      return '<clef><sign>F</sign><line>4</line><clef-octave-change>-1</clef-octave-change></clef>';
    case 'percussion':
      return '<clef><sign>percussion</sign></clef>';
    default:
      return '<clef><sign>G</sign><line>2</line></clef>';
  }
}

export function exportMusicXml(project: ScoreProject): string {
  const cap = measureCapacity(project.timeSignature);
  const tl = buildTimeline(project);
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  lines.push(
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
  );
  lines.push('<score-partwise version="3.1">');
  lines.push(`  <work><work-title>${esc(project.title)}</work-title></work>`);
  lines.push('  <identification>');
  if (project.composer) lines.push(`    <creator type="composer">${esc(project.composer)}</creator>`);
  lines.push('    <encoding><software>School Score Studio</software></encoding>');
  lines.push('  </identification>');
  lines.push('  <part-list>');
  // Guide instrument as midi-program (1-based in MusicXML); percussion parts go to channel 10.
  let melodicCh = 0;
  project.tracks.forEach((t, i) => {
    const id = `P${i + 1}`;
    const perc = t.clef === 'percussion';
    const ch = perc ? 10 : [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16][melodicCh++ % 15];
    const midi = perc
      ? `<midi-instrument id="${id}-I1"><midi-channel>10</midi-channel></midi-instrument>`
      : `<midi-instrument id="${id}-I1"><midi-channel>${ch}</midi-channel><midi-program>${instrumentOf(t) + 1}</midi-program></midi-instrument>`;
    lines.push(
      `    <score-part id="${id}"><part-name>${esc(t.name)}</part-name><score-instrument id="${id}-I1"><instrument-name>${esc(t.name)}</instrument-name></score-instrument>${midi}</score-part>`,
    );
  });
  lines.push('  </part-list>');

  project.tracks.forEach((t, ti) => {
    lines.push(`  <part id="P${ti + 1}">`);
    let hyphenOpen = false;
    t.measures.forEach((m, mi) => {
      lines.push(`    <measure number="${mi + 1}">`);
      if (mi === 0) {
        lines.push('      <attributes>');
        lines.push('        <divisions>96</divisions>');
        lines.push(`        <key><fifths>${KEY_FIFTHS[project.keySignature]}</fifths><mode>major</mode></key>`);
        lines.push(`        <time><beats>${project.timeSignature.beats}</beats><beat-type>${project.timeSignature.beatValue}</beat-type></time>`);
        lines.push(`        ${clefXml(t.clef)}`);
        lines.push('      </attributes>');
        if (ti === 0) {
          lines.push(
            `      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${project.tempo}</per-minute></metronome></direction-type><sound tempo="${project.tempo}"/></direction>`,
          );
        }
      }
      if (!m.events.length) {
        lines.push(`      <note><rest measure="yes"/><duration>${tl.measureLengths[mi] ?? cap}</duration><voice>1</voice></note>`);
      }
      let tieIn = mi > 0 && !!lastEvent(t.measures[mi - 1].events)?.tieToNext;
      for (const e of m.events) {
        const parts: string[] = ['      <note>'];
        if (e.kind === 'rest' || !e.pitch) {
          parts.push('<rest/>');
        } else if (t.clef === 'percussion') {
          parts.push(`<unpitched><display-step>${e.pitch.step}</display-step><display-octave>${e.pitch.octave}</display-octave></unpitched>`);
        } else {
          parts.push(
            `<pitch><step>${e.pitch.step}</step>${e.pitch.alter ? `<alter>${e.pitch.alter}</alter>` : ''}<octave>${e.pitch.octave}</octave></pitch>`,
          );
        }
        parts.push(`<duration>${eventTicks(e)}</duration>`);
        const isNote = e.kind === 'note' && !!e.pitch;
        if (isNote && tieIn) parts.push('<tie type="stop"/>');
        if (isNote && e.tieToNext) parts.push('<tie type="start"/>');
        parts.push('<voice>1</voice>');
        parts.push(`<type>${TYPE[e.duration]}</type>`);
        for (let d = 0; d < e.dots; d++) parts.push('<dot/>');
        const notations = [
          isNote && tieIn ? '<tied type="stop"/>' : '',
          isNote && e.tieToNext ? '<tied type="start"/>' : '',
          isNote && e.slurEnd ? '<slur type="stop" number="1"/>' : '',
          isNote && e.slurStart ? '<slur type="start" number="1"/>' : '',
        ].join('');
        if (notations) parts.push(`<notations>${notations}</notations>`);
        if (isNote && e.lyric) {
          const hyphen = e.lyric.endsWith('-');
          const text = hyphen ? e.lyric.slice(0, -1) : e.lyric;
          const syllabic = hyphen ? (hyphenOpen ? 'middle' : 'begin') : hyphenOpen ? 'end' : 'single';
          hyphenOpen = hyphen;
          parts.push(`<lyric number="1"><syllabic>${syllabic}</syllabic><text>${esc(text)}</text></lyric>`);
        }
        parts.push('</note>');
        lines.push(parts.join(''));
        tieIn = isNote && !!e.tieToNext;
      }
      lines.push('    </measure>');
    });
    lines.push('  </part>');
  });
  lines.push('</score-partwise>');
  return lines.join('\n');
}

function lastEvent<T>(list: T[]): T | undefined {
  return list[list.length - 1];
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

/** Unpacks a compressed .mxl file to its MusicXML text. */
export async function unpackMxl(buf: ArrayBuffer): Promise<string> {
  const entries = readZip(buf);
  const dec = new TextDecoder();
  const container = entries.find((e) => e.name === 'META-INF/container.xml');
  let path: string | null = null;
  if (container) {
    const doc = new DOMParser().parseFromString(dec.decode(await container.read()), 'application/xml');
    path = doc.querySelector('rootfile')?.getAttribute('full-path') ?? null;
  }
  const entry =
    entries.find((e) => e.name === path) ??
    entries.find((e) => !e.name.startsWith('META-INF/') && /\.(xml|musicxml)$/i.test(e.name));
  if (!entry) throw new Error(tr('No MusicXML score inside the .mxl file'));
  return dec.decode(await entry.read());
}

const kids = (el: Element, name: string) => Array.from(el.children).filter((c) => c.tagName === name);
const kid = (el: Element, name: string) => Array.from(el.children).find((c) => c.tagName === name) ?? null;
const num = (el: Element | null, name: string, fallback: number) => {
  const t = el ? kid(el, name)?.textContent : null;
  const n = t != null ? Number(t) : NaN;
  return Number.isFinite(n) ? n : fallback;
};

export function importMusicXml(text: string, fileName: string): ImportedScore {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error(tr('The MusicXML file is not well-formed XML'));
  const root = doc.documentElement;
  if (root.tagName === 'score-timewise') throw new Error(tr('Timewise MusicXML is not supported; export it as partwise'));
  if (root.tagName !== 'score-partwise') throw new Error(tr('Not a MusicXML score'));
  const warnings: string[] = [];
  const title =
    root.querySelector('work > work-title')?.textContent?.trim() ||
    root.querySelector('movement-title')?.textContent?.trim() ||
    fileName.replace(/\.(musicxml|xml|mxl)$/i, '');
  const composer = root.querySelector('identification > creator[type="composer"]')?.textContent?.trim() ?? '';
  const names = new Map<string, string>();
  const programs = new Map<string, number>();
  for (const sp of Array.from(root.querySelectorAll('part-list > score-part'))) {
    names.set(sp.getAttribute('id') ?? '', sp.querySelector('part-name')?.textContent?.trim() ?? '');
    const prog = Number(sp.querySelector('midi-instrument > midi-program')?.textContent);
    if (Number.isInteger(prog) && prog >= 1 && prog <= 128) programs.set(sp.getAttribute('id') ?? '', prog - 1);
  }

  let tempo: number | null = null;
  let fifths: number | null = null;
  let time: [number, number] | null = null;
  let timeChanged = false;
  let pickupShift: number | null = null;
  const voices: ImportedVoice[] = [];

  for (const part of kids(root, 'part')) {
    const notes: ImportedNote[] = [];
    let divisions = 1;
    let clef: ClefType | undefined;
    let voiceId: string | null = null;
    let measureStart = 0;
    let multiVoice = false;
    let chordReduced = false;
    let pending: ImportedNote | null = null; // open tie
    let lastRecorded: ImportedNote | null = null;
    kids(part, 'measure').forEach((measure, mi) => {
      let pos = 0;
      let maxPos = 0;
      const toTicks = (d: number) => Math.round((d * 96) / divisions);
      for (const el of Array.from(measure.children)) {
        if (el.tagName === 'attributes') {
          divisions = num(el, 'divisions', divisions);
          const key = kid(el, 'key');
          if (key && fifths === null) fifths = num(key, 'fifths', 0);
          const tm = kid(el, 'time');
          if (tm) {
            const t: [number, number] = [num(tm, 'beats', 4), num(tm, 'beat-type', 4)];
            if (!time) time = t;
            else if (t[0] !== time[0] || t[1] !== time[1]) timeChanged = true;
          }
          const c = kid(el, 'clef');
          if (c && !clef) {
            const sign = kid(c, 'sign')?.textContent;
            const oct = num(c, 'clef-octave-change', 0);
            clef =
              sign === 'F'
                ? oct === -1
                  ? 'bass_8vb'
                  : 'bass'
                : sign === 'C'
                  ? 'alto'
                  : sign === 'percussion'
                    ? 'percussion'
                    : oct === -1
                      ? 'treble_8vb'
                      : 'treble';
          }
        } else if (el.tagName === 'direction' || el.tagName === 'sound') {
          const s = el.tagName === 'sound' ? el : el.querySelector('sound');
          const t = s?.getAttribute('tempo');
          if (t && tempo === null) tempo = Number(t);
        } else if (el.tagName === 'backup') {
          pos -= toTicks(num(el, 'duration', 0));
        } else if (el.tagName === 'forward') {
          pos += toTicks(num(el, 'duration', 0));
          maxPos = Math.max(maxPos, pos);
        } else if (el.tagName === 'note') {
          if (kid(el, 'grace') || kid(el, 'cue')) continue;
          const dur = toTicks(num(el, 'duration', 0));
          const isChord = !!kid(el, 'chord');
          const v = kid(el, 'voice')?.textContent ?? '1';
          voiceId ??= v;
          const start = isChord && lastRecorded && voiceId === v ? lastRecorded.startTick - measureStart : pos;
          if (!isChord) {
            pos += dur;
            maxPos = Math.max(maxPos, pos);
          }
          if (v !== voiceId) {
            multiVoice = true;
            continue;
          }
          if (kid(el, 'rest')) continue;
          const pitchEl = kid(el, 'pitch');
          const unp = kid(el, 'unpitched');
          let pitch: Pitch | undefined;
          if (pitchEl) {
            pitch = {
              step: (kid(pitchEl, 'step')?.textContent ?? 'C') as Step,
              alter: Math.max(-2, Math.min(2, Math.round(num(pitchEl, 'alter', 0)))) as Pitch['alter'],
              octave: num(pitchEl, 'octave', 4),
            };
          } else if (unp) {
            pitch = { step: (kid(unp, 'display-step')?.textContent ?? 'C') as Step, alter: 0, octave: num(unp, 'display-octave', 4) };
          } else continue;
          const midi = pitchToMidi(pitch);
          const abs = measureStart + start;
          if (isChord && lastRecorded && lastRecorded.startTick === abs) {
            chordReduced = true;
            if (midi > lastRecorded.midi) Object.assign(lastRecorded, { midi, pitch });
            continue;
          }
          const ties = kids(el, 'tie').map((t) => t.getAttribute('type'));
          const lyricEl = kid(el, 'lyric');
          let lyric: string | undefined;
          if (lyricEl) {
            const txt = kids(lyricEl, 'text').map((t) => t.textContent ?? '').join('').trim();
            const syl = kid(lyricEl, 'syllabic')?.textContent ?? 'single';
            if (txt) lyric = syl === 'begin' || syl === 'middle' ? `${txt}-` : txt;
          }
          const slurs = kids(el, 'notations')
            .flatMap((nt) => kids(nt, 'slur'))
            .map((s) => s.getAttribute('type'));
          const slurStart = slurs.includes('start') || undefined;
          const slurEnd = slurs.includes('stop') || undefined;
          if (ties.includes('stop') && pending && pending.midi === midi && pending.endTick === abs) {
            pending.endTick = abs + dur;
            if (slurEnd) pending.slurEnd = true;
            if (slurStart) pending.slurStart = true;
          } else {
            const n: ImportedNote = { startTick: abs, endTick: abs + dur, midi, pitch, lyric, slurStart, slurEnd };
            notes.push(n);
            lastRecorded = n;
            pending = n;
          }
          if (!ties.includes('start')) pending = null;
        }
      }
      if (mi === 0 && pickupShift === null && time) {
        const cap = time[0] * 96 * (4 / time[1]);
        // A short first bar is a pickup: shift everything so it ends where bar 2 begins.
        pickupShift = maxPos > 0 && maxPos < cap ? cap - maxPos : 0;
      }
      // An empty <measure/> still occupies a full bar.
      measureStart += maxPos || (time ? time[0] * 96 * (4 / time[1]) : 384);
    });
    if (chordReduced) warnings.push(tr('{name}: chords were reduced to the top note', { name: names.get(part.getAttribute('id') ?? '') || tr('A part') }));
    if (multiVoice) warnings.push(tr('{name}: only its first voice was imported', { name: names.get(part.getAttribute('id') ?? '') || tr('A part') }));
    const shift = pickupShift ?? 0;
    voices.push({
      name: names.get(part.getAttribute('id') ?? '') || `Part ${voices.length + 1}`,
      clef,
      ...(programs.has(part.getAttribute('id') ?? '') ? { instrument: programs.get(part.getAttribute('id') ?? '')! } : {}),
      notes: notes.map((n) => ({ ...n, startTick: n.startTick + shift, endTick: n.endTick + shift })),
    });
  }
  if (timeChanged) warnings.push(tr('Time signature changes were ignored; the first one is used'));
  const ts = normaliseTimeSignature(time?.[0] ?? 4, time?.[1] ?? 4);
  if (ts.changed) warnings.push(tr('Unsupported time signature replaced by 4/4'));
  return {
    title,
    composer,
    tempo: tempo ?? 100,
    timeSignature: ts.ts,
    keySignature: keyFromFifths(fifths ?? 0),
    voices,
    warnings,
  };
}
