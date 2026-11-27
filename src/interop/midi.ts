import type { ScoreProject } from '../types/score';
import { KEY_FIFTHS } from '../lib/music';
import { drumPriority, gmDrumToStaff, staffToGmDrum } from '../lib/drums';
import {
  keyFromFifths,
  normaliseTimeSignature,
  projectNotes,
  type ImportedNote,
  type ImportedScore,
  type ImportedVoice,
} from './scoreBuild';
import { t as tr } from '../i18n';
import { instrumentOf } from '../lib/instruments';
import { isSamulPreset, strokeByCode } from '../samulnori/strokes';
import { hasDynamics, trackDynamics, velocityAt } from '../lib/dynamics';
import { isLinearOrder, playOrder } from '../lib/repeats';

/**
 * Standard MIDI File (SMF) export and import.
 * Export: format 1, 96 PPQ (the editor's own tick grid, so no rounding), a
 * conductor track (tempo, time and key signature) and one track per voice
 * with its name, lyrics as lyric meta events and its guide instrument as a
 * General MIDI program change (percussion voices on channel 10).
 * Repeats and jumps are written out in playing order (lib/repeats.ts), so the
 * file sounds like the app's playback; dynamics move with their bars.
 * Import reads the first program change of each channel as the voice's instrument.
 */

const PPQ = 96;

function vlq(n: number): number[] {
  const bytes = [n & 0x7f];
  n >>= 7;
  while (n > 0) {
    bytes.unshift((n & 0x7f) | 0x80);
    n >>= 7;
  }
  return bytes;
}

function chunk(id: string, data: number[]): number[] {
  const len = data.length;
  return [...[...id].map((c) => c.charCodeAt(0)), (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...data];
}

function textBytes(s: string): number[] {
  return [...new TextEncoder().encode(s)];
}

function meta(type: number, data: number[]): number[] {
  return [0xff, type, ...vlq(data.length), ...data];
}

/**
 * Played copies of the score, one per bar in playing order: notes starting in
 * `measure` move by `shift` ticks. A note held across a bar line is cut at
 * `runEnd` (written ticks), the end of the run of bars that follow each other
 * in play as written.
 */
interface PlaySlot {
  from: number;
  to: number;
  shift: number;
  runEnd: number;
}

export function playSlots(project: ScoreProject, measureStarts: number[]): PlaySlot[] {
  const n = measureStarts.length - 1;
  const order = playOrder(project);
  if (isLinearOrder(order, n)) return [{ from: 0, to: measureStarts[n], shift: 0, runEnd: Infinity }];
  const slots: PlaySlot[] = [];
  let at = 0;
  for (const m of order) {
    slots.push({ from: measureStarts[m], to: measureStarts[m + 1], shift: at - measureStarts[m], runEnd: 0 });
    at += measureStarts[m + 1] - measureStarts[m];
  }
  for (let k = slots.length - 1; k >= 0; k--) {
    const next = slots[k + 1];
    slots[k].runEnd = next && order[k + 1] === order[k] + 1 ? next.runEnd : slots[k].to;
  }
  return slots;
}

export function exportMidi(project: ScoreProject): Uint8Array {
  const { tracks, measureStarts } = projectNotes(project);
  const slots = playSlots(project, measureStarts);
  const out: number[] = [];
  const nTracks = tracks.length + 1;
  out.push(...chunk('MThd', [0, 1, (nTracks >> 8) & 255, nTracks & 255, 0, PPQ]));

  const usPerQuarter = Math.round(60_000_000 / project.tempo);
  const ts = project.timeSignature;
  const conductor = [
    0, ...meta(0x03, textBytes(project.title)),
    0, ...meta(0x51, [(usPerQuarter >> 16) & 255, (usPerQuarter >> 8) & 255, usPerQuarter & 255]),
    0, ...meta(0x58, [ts.beats, Math.log2(ts.beatValue), 24, 8]),
    0, ...meta(0x59, [KEY_FIFTHS[project.keySignature] & 255, 0]),
    0, ...meta(0x2f, []),
  ];
  out.push(...chunk('MTrk', conductor));

  const MELODIC_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
  let melodic = 0;
  for (const { track, notes } of tracks) {
    const samul = isSamulPreset(track.preset);
    const perc = track.clef === 'percussion' || samul;
    const ch = perc ? 9 : MELODIC_CHANNELS[melodic++ % MELODIC_CHANNELS.length];
    type Ev = { tick: number; order: number; bytes: number[] };
    const evs: Ev[] = [{ tick: 0, order: 0, bytes: meta(0x03, textBytes(track.name)) }];
    if (!perc) evs.push({ tick: 0, order: 1, bytes: [0xc0 | ch, instrumentOf(track) & 127] });
    // Score dynamics become note velocities (mf = 80, the old fixed value).
    const dyn = !samul && hasDynamics(track) ? trackDynamics(track, measureStarts) : null;
    for (const slot of slots)
    for (const written of notes) {
      if (written.startTick < slot.from || written.startTick >= slot.to) continue;
      // Velocity and lyric come from the written place; time from the played one.
      const vel0 = samul ? 0 : velocityAt(dyn, written.startTick);
      const n = { ...written, startTick: written.startTick + slot.shift, endTick: Math.min(written.endTick, slot.runEnd) + slot.shift };
      if (samul) {
        // Samulnori strokes become one or more General MIDI drum keys (none for a silent stop).
        const stroke = strokeByCode(n.midi);
        for (const key of stroke?.gm ?? []) {
          const vel = Math.max(1, Math.round(stroke!.vel * 120));
          evs.push({ tick: n.startTick, order: 3, bytes: [0x90 | ch, key, vel] });
          evs.push({ tick: n.endTick, order: 1, bytes: [0x80 | ch, key, 0] });
        }
        continue;
      }
      // Percussion staff positions become General MIDI drum keys.
      const key = perc ? staffToGmDrum(n.midi) : n.midi & 127;
      if (n.lyric) evs.push({ tick: n.startTick, order: 2, bytes: meta(0x05, textBytes(n.lyric)) });
      evs.push({ tick: n.startTick, order: 3, bytes: [0x90 | ch, key, vel0] });
      evs.push({ tick: n.endTick, order: 1, bytes: [0x80 | ch, key, 0] });
    }
    evs.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const data: number[] = [];
    let last = 0;
    for (const e of evs) {
      data.push(...vlq(e.tick - last), ...e.bytes);
      last = e.tick;
    }
    data.push(0, ...meta(0x2f, []));
    out.push(...chunk('MTrk', data));
  }
  return new Uint8Array(out);
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

export function importMidi(bytes: Uint8Array, fileName: string): ImportedScore {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 14 || tag(0) !== 'MThd') throw new Error(tr('Not a standard MIDI file'));
  const format = v.getUint16(8);
  const nTracks = v.getUint16(10);
  const division = v.getUint16(12);
  if (division & 0x8000) throw new Error(tr('SMPTE-timed MIDI files are not supported'));
  const scale = 96 / division;
  const warnings: string[] = [];
  let tempo: number | null = null;
  let timeSig: [number, number] | null = null;
  let fifths: number | null = null;
  let tempoChanges = 0;
  let title = '';

  type RawNote = ImportedNote & { channel: number };
  const parsed: { name: string; notes: RawNote[]; lyrics: { tick: number; text: string }[]; programs: Map<number, number> }[] = [];
  const dec = new TextDecoder();
  let p = 8 + v.getUint32(4);
  for (let t = 0; t < nTracks && p + 8 <= bytes.length; t++) {
    if (tag(p) !== 'MTrk') {
      p += 8 + v.getUint32(p + 4);
      t--;
      continue;
    }
    const end = p + 8 + v.getUint32(p + 4);
    let q = p + 8;
    p = end;
    const track = { name: '', notes: [] as RawNote[], lyrics: [] as { tick: number; text: string }[], programs: new Map<number, number>() };
    const open = new Map<number, { tick: number; vel: number }[]>();
    let tick = 0;
    let status = 0;
    const readVlq = () => {
      let n = 0;
      for (let k = 0; k < 4; k++) {
        const b = bytes[q++];
        n = (n << 7) | (b & 0x7f);
        if (!(b & 0x80)) break;
      }
      return n;
    };
    while (q < end) {
      tick += readVlq();
      let b = bytes[q];
      if (b & 0x80) {
        status = b;
        q++;
      } else if (!status) throw new Error(tr('Damaged MIDI track'));
      b = status;
      if (b === 0xff) {
        const type = bytes[q++];
        const len = readVlq();
        const data = bytes.subarray(q, q + len);
        q += len;
        status = 0;
        if (type === 0x03 && !track.name) track.name = dec.decode(data).trim();
        if (type === 0x05) track.lyrics.push({ tick, text: dec.decode(data).trim() });
        if (type === 0x51 && len === 3) {
          const bpm = 60_000_000 / ((data[0] << 16) | (data[1] << 8) | data[2]);
          if (tempo === null) tempo = bpm;
          else if (Math.abs(bpm - tempo) > 0.5) tempoChanges++;
        }
        if (type === 0x58 && len >= 2 && !timeSig) timeSig = [data[0], 2 ** data[1]];
        if (type === 0x59 && len >= 1 && fifths === null) fifths = (data[0] << 24) >> 24;
        continue;
      }
      if (b === 0xf0 || b === 0xf7) {
        q += readVlq();
        status = 0;
        continue;
      }
      const type = b & 0xf0;
      const ch = b & 0x0f;
      const d1 = bytes[q++];
      const d2 = type === 0xc0 || type === 0xd0 ? 0 : bytes[q++];
      const key = ch * 128 + d1;
      if (type === 0xc0 && !track.programs.has(ch)) track.programs.set(ch, d1 & 127);
      if (type === 0x90 && d2 > 0) {
        const list = open.get(key) ?? [];
        list.push({ tick, vel: d2 });
        open.set(key, list);
      } else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
        const on = open.get(key)?.shift();
        if (on && tick > on.tick) track.notes.push({ startTick: on.tick * scale, endTick: tick * scale, midi: d1, channel: ch });
      }
    }
    if (t === 0 && track.name) title = track.name;
    parsed.push(track);
  }
  if (tempoChanges) warnings.push(tr('Tempo changes were ignored; the first tempo is used'));

  const voices: ImportedVoice[] = [];
  parsed.forEach((trk, ti) => {
    const channels = [...new Set(trk.notes.map((n) => n.channel))];
    for (const ch of channels) {
      const notes = trk.notes.filter((n) => n.channel === ch);
      for (const ly of trk.lyrics) {
        const target = notes.find((n) => Math.abs(n.startTick - ly.tick * scale) < 6);
        if (target && !target.lyric && ly.text) target.lyric = ly.text;
      }
      const drums = ch === 9;
      // Notation programs often leave the drum staff with a generic name such as "Staff-5".
      const generic = !trk.name || /^(staff|track|channel)[\s_-]*\d*$/i.test(trk.name);
      const base = drums && generic ? tr('Drums') : trk.name || (format === 0 ? `Channel ${ch + 1}` : `Track ${ti}`);
      voices.push({
        name: channels.length > 1 ? `${base} ${ch + 1}` : base,
        clef: drums ? 'percussion' : undefined,
        ...(!drums && trk.programs.has(ch) ? { instrument: trk.programs.get(ch)! } : {}),
        notes: notes.map(({ channel: _c, ...n }) => {
          if (!drums) return n;
          // General MIDI drum keys -> drum staff positions (kick F4, snare C5, hi-hat G5 ...).
          const pos = gmDrumToStaff(n.midi);
          return { ...n, midi: pos.midi, pitch: pos.pitch, priority: drumPriority(pos.midi) };
        }),
      });
    }
  });
  const ts = normaliseTimeSignature(timeSig?.[0] ?? 4, timeSig?.[1] ?? 4);
  if (ts.changed) warnings.push(tr('Unsupported time signature replaced by 4/4'));
  return {
    title: title || fileName.replace(/\.(mid|midi)$/i, ''),
    composer: '',
    tempo: tempo ?? 120,
    timeSignature: ts.ts,
    keySignature: keyFromFifths(fifths ?? 0),
    voices,
    warnings,
  };
}
