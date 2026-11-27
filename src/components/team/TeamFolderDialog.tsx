import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEditor } from '../../store/projectStore';
import { useMixer } from '../../store/mixerStore';
import { engine } from '../../audio/engine';
import { needsUpload, useFolder, type FolderFailure } from '../../storage/folderStore';
import { inviteCode, inviteLink } from '../../storage/folderLink';
import { BRIDGE_SCRIPT } from '../../storage/bridgeScript';
import type { StorageErrorCode } from '../../storage/types';
import { buildBundle, BUNDLE_SUFFIX } from '../../interop/bundle';
import { pickFile, saveBlob } from '../../interop/download';
import { btnCls, inputCls, Note, primaryCls, Progress, Section } from '../tools/ui';
import { CloseIcon } from '../icons';
import { useT, type TFn } from '../../i18n';

/** Plain-language advice for each storage error: what happened and what to check. */
const ADVICE: Record<StorageErrorCode, { title: string; checks: string[] }> = {
  bad_link: {
    title: 'That does not look like a folder link, folder key or invite code.',
    checks: [
      'In Google Drive, right-click the song folder, choose Share, then Copy link, and paste it here.',
      'A folder key is the long code after /folders/ in the folder link.',
    ],
  },
  not_folder: {
    title: 'That link opens a file, not a folder.',
    checks: ['Open the folder that holds the song in Drive and copy the link of the folder itself.'],
  },
  no_bridge: {
    title: 'This browser does not know the team connection yet.',
    checks: [
      'Ask the team member who set it up for the invite code and paste the invite code here.',
      'Or set it up yourself once under Team connection below.',
    ],
  },
  bad_bridge: {
    title: 'The team connection does not answer.',
    checks: [
      'Check that the whole connection address was copied (it ends with /exec).',
      'In the script deployment, Who has access must be Anyone.',
      'After changing the script, it must be deployed again as a new version.',
    ],
  },
  not_found: {
    title: 'The folder could not be found.',
    checks: [
      'Check that the link or key was copied completely.',
      'The folder must be shared, as Editor, with the person who set up the team connection.',
      'The folder may have been deleted or moved to the trash.',
    ],
  },
  no_access: {
    title: 'The folder can be opened but not changed.',
    checks: ['Ask the folder owner to give the team connection owner Editor access to the folder.'],
  },
  key: {
    title: 'The team key does not match.',
    checks: ['Paste the newest invite code from your team.'],
  },
  busy: {
    title: 'Someone else is uploading right now.',
    checks: ['Wait a few seconds and try again.'],
  },
  too_large: {
    title: 'This recording is too large to upload in one go.',
    checks: ['Record audio only, or record a shorter part.'],
  },
  network: {
    title: 'The connection dropped.',
    checks: ['Check the internet connection and try again.'],
  },
  format: {
    title: 'The folder content could not be read.',
    checks: [
      'It may have been made by a newer version of the app.',
      'A file in the folder may have been edited or replaced by hand.',
    ],
  },
  cancelled: { title: 'Cancelled.', checks: [] },
};

function Advice({ failure, onRetry, t }: { failure: FolderFailure; onRetry?: () => void; t: TFn }) {
  const a = ADVICE[failure.code];
  const addressOnly = failure.code === 'bad_link' && failure.detail === 'address saved, folder missing';
  return (
    <div className="space-y-1 rounded border border-red-500/40 bg-red-950/30 p-2" role="alert">
      <p className="text-xs text-red-200">
        {addressOnly ? t('The team connection address was saved. Now paste the song folder link.') : t(a.title)}
      </p>
      {!addressOnly && a.checks.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
          {a.checks.map((c) => (
            <li key={c}>{t(c)}</li>
          ))}
        </ul>
      )}
      {onRetry && (
        <button type="button" className={btnCls} onClick={onRetry}>
          {t('Try again')}
        </button>
      )}
    </div>
  );
}

function timeText(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const POLL_MS = 30_000;

/**
 * Team folder: connect a song to a shared Drive folder, see which voices are
 * recorded, sing along with the others and upload your part. Folder work runs
 * in storage/folderStore; recording uses the normal engine API.
 */
export function TeamFolderDialog({ onClose, initialInput = '' }: { onClose: () => void; initialInput?: string }) {
  const t = useT();
  const tracks = useEditor((s) => s.project.tracks);
  const projectTitle = useEditor((s) => s.project.title);
  const { recordings, transport, recordingTrackId } = useMixer(
    useShallow((s) => ({ recordings: s.recordings, transport: s.transport, recordingTrackId: s.recordingTrackId })),
  );
  const f = useFolder();
  const [input, setInput] = useState(initialInput);
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ label: string; value: number } | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const [bridgeDraft, setBridgeDraft] = useState(f.bridgeUrl);
  const [keyDraft, setKeyDraft] = useState(f.teamKey);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
    if (initialInput) void useFolder.getState().connect(initialInput);
    else void useFolder.getState().resume();
  }, [initialInput]);

  // Look for new recordings now and then while the dialog is open and nothing is playing.
  useEffect(() => {
    const id = setInterval(() => {
      if (useMixer.getState().transport === 'stopped' && document.visibilityState === 'visible') void useFolder.getState().refresh();
    }, POLL_MS);
    return () => clearInterval(id);
  }, []);

  const connected = !!f.config && !!f.manifest;
  const isBridge = f.config?.provider === 'bridge';
  const myTrackId = f.myTrackId && tracks.some((x) => x.id === f.myTrackId) ? f.myTrackId : null;
  const myTrack = tracks.find((x) => x.id === myTrackId) ?? null;
  const stopped = transport === 'stopped';
  const recordingMine = recordingTrackId !== null && recordingTrackId === myTrackId;
  const working = f.status === 'connecting' || f.status === 'syncing';

  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 1500);
    } catch {
      setCopied(null);
    }
  };

  const startRecording = () => {
    if (!myTrackId) return;
    const m = useMixer.getState();
    // Solo would leave only the voice being recorded, which is silent: hear everyone else.
    if (m.mode === 'solo') m.setMode('all');
    useEditor.getState().setActiveTrack(myTrackId);
    void engine.record(myTrackId, 0);
  };
  const listen = () => {
    if (stopped) void engine.play(0);
  };

  const slots = f.manifest?.slots ?? {};
  const slotFor = (trackId: string) => slots[trackId] ?? Object.values(slots).find((s) => s.voiceName && s.voiceName === tracks.find((x) => x.id === trackId)?.name && !tracks.some((x) => x.id === s.trackId));
  const mySlot = myTrackId ? slotFor(myTrackId) : undefined;
  const myPending = myTrackId ? needsUpload(myTrackId, f.applied, recordings) : false;
  const myTransfer = myTrackId ? f.transfers[myTrackId] : undefined;
  const myFailure = myTrackId ? f.slotFailures[myTrackId] : undefined;
  const nickOk = f.nickname.trim().length > 0;
  const canUpload = isBridge && connected && f.scoreState !== 'needScore' && !!myTrackId && myPending && nickOk && stopped && !myTransfer;

  const busyRun = async (fn: () => Promise<void>) => {
    setLocalError(null);
    setBusy({ label: t('Starting'), value: 0 });
    try {
      await fn();
    } catch (err) {
      setLocalError(t((err as Error).message));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' && !busy) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t('Team folder')}
        className="flex max-h-full w-full max-w-2xl flex-col rounded-xl border border-slate-700 bg-[#0F172A] shadow-2xl outline-none"
      >
        <div className="flex h-12 shrink-0 items-center border-b border-slate-800 px-4">
          <h2 className="text-sm font-semibold text-slate-100">{t('Team folder')}</h2>
          <span className="ml-2 truncate text-xs text-slate-500">{projectTitle}</span>
          <button
            type="button"
            onClick={onClose}
            disabled={!!busy}
            className="ml-auto flex h-7 w-7 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            aria-label={t('Close')}
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {/* ---------------- Folder ---------------- */}
          <Section title="Song folder">
            {connected ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-slate-100">{f.folderName || f.config!.folderId}</span>
                  <span className="text-[11px] text-slate-500">
                    {working
                      ? t('Checking for new recordings')
                      : f.lastSyncAt
                        ? t('Up to date ({time})', { time: new Date(f.lastSyncAt).toLocaleTimeString() })
                        : ''}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={btnCls} disabled={working} onClick={() => void f.refresh()}>
                    {t('Refresh')}
                  </button>
                  {isBridge && (
                    <>
                      <button
                        type="button"
                        className={btnCls}
                        onClick={() => void copy('invite', inviteLink(inviteCode(f.config!.folderId, f.config!.bridgeUrl, f.config!.teamKey)))}
                        title={t('A link that opens this app and connects to this folder')}
                      >
                        {copied === 'invite' ? t('Copied') : t('Copy invite link')}
                      </button>
                      <button
                        type="button"
                        className={btnCls}
                        onClick={() => void copy('code', inviteCode(f.config!.folderId, f.config!.bridgeUrl, f.config!.teamKey))}
                      >
                        {copied === 'code' ? t('Copied') : t('Copy invite code')}
                      </button>
                      <button type="button" className={btnCls} onClick={() => void copy('key', f.config!.folderId)}>
                        {copied === 'key' ? t('Copied') : t('Copy folder key')}
                      </button>
                    </>
                  )}
                  <button type="button" className={btnCls} onClick={() => f.disconnect()} disabled={!stopped}>
                    {t('Disconnect')}
                  </button>
                </div>
                {f.scoreState === 'needScore' && f.manifest?.project && (
                  <div className="space-y-1.5 rounded border border-amber-500/40 bg-amber-950/20 p-2">
                    <p className="text-xs text-amber-200">
                      {t('This folder holds another song ({title}). Open its score to join the recordings.', {
                        title: f.manifest.project.title || t('untitled'),
                      })}
                    </p>
                    <Note>{t('Your current score is replaced; Ctrl+Z brings it back.')}</Note>
                    <button type="button" className={primaryCls} disabled={working || !stopped} onClick={() => void f.loadFolderScore()}>
                      {t("Open the folder's score")}
                    </button>
                  </div>
                )}
                {f.scoreState === 'emptyFolder' && isBridge && (
                  <div className="space-y-1.5 rounded border border-slate-600 p-2">
                    <p className="text-xs text-slate-300">{t('The folder is empty. Put this song in it so the team can join.')}</p>
                    <button type="button" className={primaryCls} disabled={working} onClick={() => void f.pushScore()}>
                      {t('Put this song in the folder')}
                    </button>
                  </div>
                )}
                {f.unmatched > 0 && (
                  <Note>{t('{count} recordings in the file match no voice of this song and were skipped.', { count: f.unmatched })}</Note>
                )}
              </div>
            ) : (
              <form
                className="flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void f.connect(input);
                }}
              >
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={t('Paste the folder link, folder key or invite code')}
                  aria-label={t('Folder link or key')}
                  className={`${inputCls} h-8 min-w-0 flex-1`}
                  spellCheck={false}
                />
                <button type="submit" className={primaryCls} disabled={!input.trim() || working}>
                  {f.status === 'connecting' ? t('Connecting') : t('Connect')}
                </button>
              </form>
            )}
            {f.failure && <Advice failure={f.failure} t={t} onRetry={f.failure.code === 'network' || f.failure.code === 'busy' ? () => void f.retry(f.failure!) : undefined} />}

            <details open={showSetup} onToggle={(e) => setShowSetup((e.target as HTMLDetailsElement).open)} className="text-xs text-slate-400">
              <summary className="cursor-pointer select-none text-[11px] text-slate-500 hover:text-slate-300">
                {t('Team connection (set up once by one member)')}
              </summary>
              <div className="mt-2 space-y-2">
                <Note>
                  {t(
                    'Team members who received an invite code or invite link can skip this. One member sets it up once; everyone else only pastes the invite.',
                  )}
                </Note>
                <ol className="list-decimal space-y-0.5 pl-4 text-[11px] text-slate-300">
                  <li>{t('Open script.google.com and create a new project.')}</li>
                  <li>{t('Replace the code with the setup script (copy button below) and save.')}</li>
                  <li>{t('Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Allow the access request.')}</li>
                  <li>{t('Paste the web app address (ending in /exec) below and save.')}</li>
                  <li>{t('Make a Drive folder for the song, connect it above, then copy the invite for the team.')}</li>
                </ol>
                <button type="button" className={btnCls} onClick={() => void copy('script', BRIDGE_SCRIPT)}>
                  {copied === 'script' ? t('Copied') : t('Copy setup script')}
                </button>
                <div className="flex flex-wrap gap-1.5">
                  <input
                    value={bridgeDraft}
                    onChange={(e) => setBridgeDraft(e.target.value)}
                    placeholder="https://script.google.com/macros/s/.../exec"
                    aria-label={t('Connection address')}
                    className={`${inputCls} min-w-0 flex-1`}
                    spellCheck={false}
                  />
                  <input
                    value={keyDraft}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    placeholder={t('Team key (optional)')}
                    aria-label={t('Team key (optional)')}
                    className={`${inputCls} w-32`}
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className={btnCls}
                    onClick={() => {
                      void (async () => {
                        const url = bridgeDraft.trim();
                        f.setBridge(url, keyDraft.trim());
                        // Retry the folder that waited for the address.
                        if (url && !f.config) await useFolder.getState().resume();
                      })();
                    }}
                  >
                    {t('Save')}
                  </button>
                </div>
                <Note>
                  {t(
                    "The connection works with the setup member's Drive permission: anyone who has the invite can add recordings to folders shared with that member. Set a team key to limit this.",
                  )}
                </Note>
              </div>
            </details>
          </Section>

          {/* ---------------- Voices ---------------- */}
          <Section title="Voices">
            <ul className="divide-y divide-slate-800">
              {tracks.map((tr) => {
                const slot = slotFor(tr.id);
                const transfer = f.transfers[tr.id];
                const failure = f.slotFailures[tr.id] ?? (slot ? f.slotFailures[slot.trackId] : undefined);
                const pending = needsUpload(tr.id, f.applied, recordings);
                return (
                  <li key={tr.id} className="flex flex-wrap items-center gap-2 py-1.5">
                    <span className="w-28 truncate text-xs font-medium text-slate-200">
                      {tr.name}
                      {tr.id === myTrackId && <span className="ml-1 text-[10px] text-blue-300">{t('(me)')}</span>}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-slate-400">
                      {slot
                        ? t('Recorded by {name}, {time}', { name: slot.nickname || t('someone'), time: timeText(slot.updatedAt) })
                        : recordings[tr.id]
                          ? t('Recorded here, not in the folder yet')
                          : t('No recording yet (guide tone plays)')}
                      {slot && pending && connected && isBridge && <span className="ml-1 text-amber-300">{t('Newer take here, not uploaded')}</span>}
                    </span>
                    {transfer && (
                      <div className="w-32">
                        <Progress value={transfer.value} label={transfer.dir === 'up' ? 'Uploading' : 'Downloading'} />
                      </div>
                    )}
                    {failure && !transfer && (
                      <button type="button" className={`${btnCls} border-red-500/60 text-red-200`} onClick={() => void f.retry(failure)} title={t(ADVICE[failure.code].title)}>
                        {t('Retry')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </Section>

          {/* ---------------- Steps ---------------- */}
          <Section title="Record my part">
            <div className="space-y-3">
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-slate-300">{t('1. Who are you?')}</p>
                <div className="flex flex-wrap gap-1.5">
                  <input
                    value={f.nickname}
                    onChange={(e) => f.setNickname(e.target.value)}
                    placeholder={t('Nickname')}
                    aria-label={t('Nickname')}
                    className={`${inputCls} w-36`}
                  />
                  <select
                    value={myTrackId ?? ''}
                    onChange={(e) => e.target.value && f.setMyTrack(e.target.value)}
                    aria-label={t('My part')}
                    className={`${inputCls} w-40`}
                    disabled={!stopped}
                  >
                    <option value="">{t('Choose my part')}</option>
                    {tracks.map((tr) => (
                      <option key={tr.id} value={tr.id}>
                        {tr.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-slate-300">{t('2. Sing along with the others')}</p>
                <Note>{t('The other voices play their recordings, or a guide tone where there is none. Your voice is silent while you sing. A one-bar count-in comes first.')}</Note>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    className={`${primaryCls} bg-red-600 hover:bg-red-500`}
                    disabled={!myTrackId || !stopped}
                    onClick={startRecording}
                  >
                    {myTrackId && recordings[myTrackId] ? t('Record again') : t('Record')}
                  </button>
                  <button type="button" className={btnCls} disabled={!stopped} onClick={listen}>
                    {t('Listen to everything')}
                  </button>
                  <button type="button" className={btnCls} disabled={stopped} onClick={() => engine.halt()}>
                    {t('Stop')}
                  </button>
                  <span className="text-[11px] text-slate-400">
                    {transport === 'countIn'
                      ? t('Count-in')
                      : recordingMine
                        ? t('Recording')
                        : transport === 'saving'
                          ? t('Saving take')
                          : transport === 'playing'
                            ? t('Playing')
                            : ''}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-slate-300">{t('3. Upload to the folder')}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={primaryCls} disabled={!canUpload} onClick={() => myTrackId && void f.upload(myTrackId)}>
                    {mySlot ? t('Upload and replace') : t('Upload')}
                  </button>
                  {myTransfer && (
                    <div className="w-40">
                      <Progress value={myTransfer.value} label={myTransfer.dir === 'up' ? 'Uploading' : 'Downloading'} />
                    </div>
                  )}
                  <span className="text-[11px] text-slate-500">
                    {!connected || !isBridge
                      ? t('Connect a Drive folder first.')
                      : !nickOk
                        ? t('Enter a nickname first.')
                        : !myTrackId
                          ? t('Choose your part first.')
                          : !recordings[myTrackId]
                            ? t('Record your part first.')
                            : !myPending
                              ? t('Your take is in the folder.')
                              : mySlot
                                ? t('This replaces the recording by {name}.', { name: mySlot.nickname || t('someone') })
                                : ''}
                  </span>
                </div>
                {myTrackId && f.notes[myTrackId] === 'video_skipped' && (
                  <Note>{t('The video was too large and was left out; the audio was uploaded.')}</Note>
                )}
                {myFailure && <Advice failure={myFailure} t={t} onRetry={() => void f.retry(myFailure)} />}
                {myTrack && myPending && recordings[myTrack.id] && (
                  <Note>{t('Tip: listen first with everything; record again if needed. Only the last take is uploaded.')}</Note>
                )}
              </div>
            </div>
          </Section>

          {/* ---------------- Local fallback ---------------- */}
          <Section title="No Drive folder? Share as a file">
            <Note>
              {t(
                "Save everything as one file and send it to the team (chat, email). Adding a teammate's file brings in their recordings voice by voice and keeps yours where it is newer.",
              )}
            </Note>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                className={btnCls}
                disabled={!!busy || !stopped}
                onClick={() =>
                  void busyRun(async () => {
                    const b = await buildBundle((label, value) => setBusy({ label, value }));
                    saveBlob(b.blob, b.fileName);
                  })
                }
              >
                {t('Save my collection as a file')}
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={!!busy || !stopped}
                onClick={() =>
                  void busyRun(async () => {
                    const file = await pickFile(`${BUNDLE_SUFFIX},.zip,application/zip`);
                    if (file) await f.openLocalBundle(file);
                  })
                }
              >
                {t("Add a teammate's file")}
              </button>
            </div>
            {busy && <Progress value={busy.value} label={busy.label} />}
            {localError && <Note tone="error">{localError}</Note>}
          </Section>
        </div>
      </div>
    </div>
  );
}
