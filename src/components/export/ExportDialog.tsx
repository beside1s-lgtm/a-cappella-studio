import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { buildStemZip, downloadStem, type StemOptions } from '../../interop/stems';
import { buildMixdown } from '../../interop/mixdown';
import { applyScoreImport, downloadMidi, downloadMusicXml, readScoreFile, SCORE_IMPORT_ACCEPT, type ScoreImport } from '../../interop/scoreFiles';
import { BUNDLE_SUFFIX, buildBundle, openBundle, type OpenedBundle } from '../../interop/bundle';
import { pickFile, saveBlob } from '../../interop/download';
import { btnCls, Note, primaryCls, Progress, Section, Segment } from '../tools/ui';
import { CloseIcon } from '../icons';
import { useLang, useT } from '../../i18n';
import { PrintScorePanel } from './PrintScorePanel';

type Busy = { label: string; value: number } | null;

/** Section the dialog scrolls to and highlights when opened from the File menu. */
export type ExportFocus = 'wav' | 'pdf' | 'score' | 'bundle';

/**
 * Export and Share: WAV stems for DAWs, MIDI / MusicXML interchange and
 * project bundles for team members. Heavy work runs in the export modules
 * (worker encoding, sequential per voice); this component only shows state.
 */
export function ExportDialog({ onClose, focus }: { onClose: () => void; focus?: ExportFocus }) {
  const tracks = useEditor((s) => s.project.tracks);
  const samul = useEditor((s) => s.project.mode === 'samulnori');
  const recordings = useMixer((s) => s.recordings);
  const [opts, setOpts] = useState<StemOptions>({ sampleRate: 48000, bitDepth: 24, version: 'raw' });
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; lines: string[] } | null>(null);
  const [scoreImport, setScoreImport] = useState<{ imp: ScoreImport; name: string } | null>(null);
  const [bundle, setBundle] = useState<{ opened: OpenedBundle; name: string } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const t = useT();
  const lang = useLang((s) => s.lang);

  useEffect(() => {
    panelRef.current?.focus();
    if (!focus) return;
    const el = panelRef.current?.querySelector<HTMLElement>(`[data-export-sec="${focus}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'start' });
    el.classList.add('export-sec-focus');
    const id = window.setTimeout(() => el.classList.remove('export-sec-focus'), 1600);
    return () => window.clearTimeout(id);
  }, [focus]);

  const withTakes = tracks.filter((tr) => recordings[tr.id]);
  const progress = (label: string, value: number) => setBusy({ label, value });

  const run = async (fn: () => Promise<string[] | void>) => {
    setMessage(null);
    setBusy({ label: t('Starting'), value: 0 });
    try {
      const lines = await fn();
      setMessage(lines?.length ? { tone: 'ok', lines } : null);
    } catch (err) {
      setMessage({ tone: 'error', lines: [t((err as Error).message)] });
    } finally {
      setBusy(null);
    }
  };

  const disabled = busy !== null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center whitespace-normal bg-black/60 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
      onKeyDown={(e) => {
        // Keep Space, number keys etc. away from the score shortcuts while the dialog is open.
        e.stopPropagation();
        if (e.key === 'Escape' && !busy) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t('Export and share')}
        className="flex max-h-full w-full max-w-2xl flex-col rounded-xl border border-slate-700 bg-[#0F172A] shadow-2xl outline-none"
      >
        <div className="flex h-12 shrink-0 items-center border-b border-slate-800 px-4">
          <h2 className="text-sm font-semibold text-slate-100">{t('Export and share')}</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={disabled}
            className="ml-auto flex h-7 w-7 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            aria-label={t('Close')}
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <div data-export-sec="wav" className="space-y-3 rounded-lg transition-shadow">
          <Section title="Finished song (all recordings in one file)">
            <Note>
              {t(
                'Mixes every recorded voice into one WAV file, as the mixer plays it: volume, mute and solo, correction and auto level. It starts at bar 1. Voices without a recording are left out.',
              )}
            </Note>
            <button
              type="button"
              className={primaryCls}
              disabled={disabled || !withTakes.length}
              onClick={() =>
                run(async () => {
                  const r = await buildMixdown(progress);
                  saveBlob(r.blob, r.fileName);
                  const mins = Math.floor(r.durationSec / 60);
                  const secs = Math.round(r.durationSec % 60);
                  return [
                    t('Saved {file} ({len}, 44.1 kHz stereo)', { file: r.fileName, len: `${mins}:${String(secs).padStart(2, '0')}` }),
                    ...r.used.map((u) => t('In the mix: {name}', { name: u.name }) + (u.notes.length ? ` (${u.notes.join('; ')})` : '')),
                    ...r.skipped.map((s) => t('Left out: {name} ({reason})', { name: s.name, reason: s.reason })),
                  ];
                })
              }
            >
              {t('Download finished song (WAV)')}
            </button>
          </Section>

          <Section title="Audio stems for mixing (lossless WAV)">
            <div className="flex flex-wrap items-center gap-2">
              <Segment
                label="Sample rate"
                value={opts.sampleRate}
                options={[
                  { id: 48000, label: '48 kHz' },
                  { id: 44100, label: '44.1 kHz' },
                ]}
                onChange={(sampleRate) => setOpts((o) => ({ ...o, sampleRate }))}
              />
              <Segment
                label="Bit depth"
                value={opts.bitDepth}
                options={[
                  { id: 24, label: '24-bit' },
                  { id: 16, label: '16-bit' },
                ]}
                onChange={(bitDepth) => setOpts((o) => ({ ...o, bitDepth }))}
              />
              <Segment
                label="Version"
                value={opts.version}
                options={[
                  { id: 'raw', label: 'Raw dry' },
                  { id: 'processed', label: 'Processed' },
                ]}
                onChange={(version) => setOpts((o) => ({ ...o, version }))}
              />
            </div>
            <Note>
              {t(
                'Every file starts at bar 1 (time 0) with latency and sync offsets applied, so all stems line up when placed at the same position in a DAW. Processed includes pitch / timing correction and auto level where they are on.',
              )}
            </Note>
            {withTakes.length ? (
              <ul className="divide-y divide-slate-800 rounded border border-slate-700/70">
                {withTakes.map((tr) => {
                  const rec = recordings[tr.id];
                  return (
                    <li key={tr.id} className="flex items-center gap-2 px-2 py-1.5 text-xs">
                      <span className="flex-1 text-slate-200">{tr.name}</span>
                      <span className="text-[11px] text-slate-500">
                        {t(rec.kind === 'video' ? 'video take, {len} s, sync {ms} ms' : 'audio take, {len} s, sync {ms} ms', {
                          len: rec.durationSec.toFixed(1),
                          ms: `${rec.offsetMs > 0 ? '+' : ''}${rec.offsetMs}`,
                        })}
                      </span>
                      <button
                        type="button"
                        className={btnCls}
                        disabled={disabled}
                        onClick={() =>
                          run(async () => {
                            const r = await downloadStem(tr.id, opts, progress);
                            return r
                              ? [t('Saved {file}', { file: r.fileName }) + (r.notes.length ? ` (${r.notes.join('; ')})` : '')]
                              : [t('Nothing to export')];
                          })
                        }
                      >
                        WAV
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <Note>{t('No recorded takes yet.')}</Note>
            )}
            <button
              type="button"
              className={primaryCls}
              disabled={disabled || !withTakes.length}
              onClick={() =>
                run(async () => {
                  const z = await buildStemZip(opts, progress);
                  saveBlob(z.blob, z.fileName);
                  return [t('Saved {file} with {n} stems and README.txt', { file: z.fileName, n: z.results.length })];
                })
              }
            >
              {t('Download all as ZIP')}
            </button>
          </Section>
          </div>

          <div data-export-sec="pdf" className="rounded-lg transition-shadow">
          <Section title="Printed score (PDF)">
            <PrintScorePanel disabled={disabled} run={run} />
          </Section>
          </div>

          <div data-export-sec="score" className="rounded-lg transition-shadow">
          <Section title="Score files">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btnCls} disabled={disabled} onClick={() => run(async () => (downloadMidi(), [t('Saved MIDI file')]))}>
                {t('Export MIDI (.mid)')}
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={disabled || samul}
                title={samul ? t('MusicXML is not available for samulnori scores; use MIDI') : undefined}
                onClick={() => run(async () => (downloadMusicXml(), [t('Saved MusicXML file')]))}
              >
                {t('Export MusicXML')}
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={disabled}
                onClick={() =>
                  run(async () => {
                    setScoreImport(null);
                    const f = await pickFile(SCORE_IMPORT_ACCEPT);
                    if (!f) return;
                    setScoreImport({ imp: await readScoreFile(f), name: f.name });
                  })
                }
              >
                {t('Import MIDI or MusicXML')}
              </button>
            </div>
            <Note>{t('PDF scores cannot be imported directly. Convert the PDF to MusicXML with MuseScore 4 (File > Import > PDF, converted online) or the free Audiveris app, then import it here. Printed scores usually convert well; scans, photos and handwriting may get notes wrong, so check after importing.')}</Note>
            {scoreImport && (
              <div className="space-y-1.5 rounded border border-slate-700/70 bg-slate-900/60 p-2">
                <p className="text-xs text-slate-200">
                  {scoreImport.name}:{' '}
                  {t('{voices} voices, {bars} bars, {bpm} BPM, {ts}, {key} major', {
                    voices: scoreImport.imp.project.tracks.length,
                    bars: scoreImport.imp.project.measureCount,
                    bpm: scoreImport.imp.project.tempo,
                    ts: `${scoreImport.imp.project.timeSignature.beats}/${scoreImport.imp.project.timeSignature.beatValue}`,
                    key: scoreImport.imp.project.keySignature,
                  })}
                </p>
                <Note>{t('Voices: {names}', { names: scoreImport.imp.project.tracks.map((v) => v.name).join(', ') })}</Note>
                {scoreImport.imp.warnings.map((w, i) => (
                  <Note key={i}>{w}</Note>
                ))}
                {withTakes.length > 0 && (
                  <Note tone="error">{t('Replacing the score removes the current voices, so their recorded takes are released.')}</Note>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={primaryCls}
                    onClick={() => {
                      applyScoreImport(scoreImport.imp, scoreImport.name);
                      setScoreImport(null);
                      setMessage({ tone: 'ok', lines: [t('Imported {file}. Undo with Ctrl+Z.', { file: scoreImport.name })] });
                    }}
                  >
                    {t('Replace current score')}
                  </button>
                  <button type="button" className={btnCls} onClick={() => setScoreImport(null)}>
                    {t('Cancel')}
                  </button>
                </div>
              </div>
            )}
          </Section>
          </div>

          <div data-export-sec="bundle" className="rounded-lg transition-shadow">
          <Section title="Project bundle for team members">
            <Note>
              {t(
                'One {suffix} file with the score, every original take (audio and video), sync offsets, latency, mixer and correction settings. A team member opens it, records or replaces their part, and sends a new bundle back.',
                { suffix: BUNDLE_SUFFIX },
              )}
            </Note>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={primaryCls}
                disabled={disabled}
                onClick={() =>
                  run(async () => {
                    const b = await buildBundle(progress);
                    saveBlob(b.blob, b.fileName);
                    return [t('Saved {file} ({n} take(s))', { file: b.fileName, n: b.takes })];
                  })
                }
              >
                {t('Export bundle')}
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={disabled}
                onClick={() =>
                  run(async () => {
                    setBundle(null);
                    const f = await pickFile(`${BUNDLE_SUFFIX},.zip,application/zip`);
                    if (!f) return;
                    setBundle({ opened: await openBundle(f), name: f.name });
                  })
                }
              >
                {t('Open bundle')}
              </button>
            </div>
            {bundle && (
              <div className="space-y-1.5 rounded border border-slate-700/70 bg-slate-900/60 p-2">
                <p className="text-xs text-slate-200">
                  {bundle.opened.preview.title}:{' '}
                  {t('{voices} voices, {takes} takes', { voices: bundle.opened.preview.voices, takes: bundle.opened.preview.takes })}
                  {bundle.opened.preview.savedAt &&
                    t(', saved {date}', { date: new Date(bundle.opened.preview.savedAt).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US') })}
                </p>
                <Note tone="error">{t('Loading replaces the current score and every current take.')}</Note>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={primaryCls}
                    onClick={() =>
                      run(async () => {
                        const r = await bundle.opened.apply(progress);
                        setBundle(null);
                        return [t('Loaded {file} with {n} take(s).', { file: bundle.name, n: r.takes }), ...r.warnings];
                      })
                    }
                  >
                    {t('Load bundle')}
                  </button>
                  <button type="button" className={btnCls} onClick={() => setBundle(null)}>
                    {t('Cancel')}
                  </button>
                </div>
              </div>
            )}
          </Section>
          </div>
        </div>

        <div className="shrink-0 space-y-1 border-t border-slate-800 px-4 py-3">
          {busy ? (
            <Progress value={busy.value} label={busy.label} />
          ) : message ? (
            message.lines.map((l, i) => (
              <Note key={i} tone={message.tone === 'error' ? 'error' : i === 0 ? 'ok' : 'muted'}>
                {l}
              </Note>
            ))
          ) : (
            <Note>{t('Files are created on this computer; nothing is uploaded.')}</Note>
          )}
        </div>
      </div>
    </div>
  );
}
