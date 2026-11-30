import { useEffect, useState, type ReactNode } from 'react';
import { useT, type TFn } from '../../i18n';
import { ping, TeamError, type TeamErrorCode } from '../../team/api';
import type { TeamFailure } from '../../team/teamStore';
import { isBridgeUrl, normalizeBridgeUrl } from '../../team/links';
import { SCRIPT_TEMPLATE_URL } from '../../team/config';
import BRIDGE_SCRIPT from '../../team/bridge.gs?raw';
import { btnCls } from '../tools/ui';

/** Plain-language advice for each team error: what happened and what to check. */
const ADVICE: Record<TeamErrorCode, { title: string; checks?: string[] }> = {
  key: { title: 'This invite link is no longer valid.', checks: ['Ask the team leader for the newest invite link.'] },
  auth: { title: 'This device is no longer signed in to the team.', checks: ['Team leader: sign in again with your name and key.', 'Team member: ask the team leader to reconnect your device, then join again with the same name.'] },
  pin: { title: 'The name or key is not right.' },
  locked: { title: 'Too many wrong tries. Try again in 15 minutes.' },
  name_taken: { title: 'Someone in the team already uses this name.', checks: ['Use another name, or ask the team leader to reconnect your device if it is you.'] },
  exists: { title: 'This folder already holds a team.', checks: ['To use it, choose "Sign in to a team I made" and enter your name and key.'] },
  no_team: { title: 'This folder has no team yet.', checks: ['Check that you pasted the team folder link, or make a new team.'] },
  not_assigned: { title: 'This song is not handed out to you any more.' },
  not_found: {
    title: 'The folder or song could not be found.',
    checks: [
      'Check that the folder link was copied completely.',
      'The folder must be in the Drive of the account that deployed the connection script.',
      'The folder may have been deleted or moved to the trash.',
    ],
  },
  no_access: { title: 'The connection script cannot change this folder.', checks: ['The account that deployed the script needs Editor access to the folder.'] },
  busy: { title: 'Many people are saving right now.', checks: ['Wait a few seconds and try again.'] },
  too_large: { title: 'This recording is too large to send in one go.', checks: ['Record a shorter part.'] },
  format: { title: 'Something in the request or the team files could not be read.' },
  bridge: { title: 'The connection script reported a problem.' },
  bad_bridge: {
    title: 'The connection script does not answer.',
    checks: [
      'Check that the whole address was copied (it ends with /exec).',
      'In the deployment, Who has access must be Anyone.',
      'After changing the script, deploy it again as a new version.',
    ],
  },
  old_bridge: { title: 'This is the old connection script.', checks: ['Replace its code with the new script (copy button) and deploy a new version.'] },
  network: { title: 'No connection to the team.', checks: ['Check the internet connection and try again.'] },
  cancelled: { title: 'Cancelled.' },
};

/** Short text of a team error (for the status line). */
export function teamErrorTitle(code: TeamErrorCode): string {
  return ADVICE[code].title;
}

export function TeamAlert({ failure, onRetry }: { failure: TeamFailure; onRetry?: () => void }) {
  const t = useT();
  const a = ADVICE[failure.code];
  const left = failure.code === 'pin' && /^\d$/.test(failure.detail) ? Number(failure.detail) : null;
  return (
    <div className="space-y-1 rounded-md border border-red-500/40 bg-red-950/30 p-2.5" role="alert">
      <p className="text-sm text-red-200">{t(a.title)}</p>
      {left !== null && <p className="text-xs text-red-300">{t('{n} tries left before a 15-minute lock.', { n: left })}</p>}
      {a.checks && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-slate-300">
          {a.checks.map((c) => (
            <li key={c}>{t(c)}</li>
          ))}
        </ul>
      )}
      {failure.code === 'bridge' && failure.detail && <p className="break-all font-mono text-[11px] text-slate-500">{failure.detail}</p>}
      {onRetry && (
        <button type="button" className={btnCls} onClick={onRetry}>
          {t('Try again')}
        </button>
      )}
    </div>
  );
}

export function CopyButton({ text, label, className = btnCls }: { text: string; label: string; className?: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Older browsers: a hidden text box.
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1800);
  };
  return (
    <button type="button" className={className} onClick={() => void copy()}>
      {done ? t('Copied') : t(label)}
    </button>
  );
}

function StepCard({ n, title, children }: { n: number; title: string; children?: ReactNode }) {
  const t = useT();
  return (
    <li className="flex gap-3 rounded-lg border border-slate-700 bg-slate-800/50 p-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">{n}</span>
      <div className="min-w-0 space-y-1.5">
        <div className="text-sm font-medium text-slate-100">{t(title)}</div>
        {children}
      </div>
    </li>
  );
}

function Hint({ text }: { text: string }) {
  const t = useT();
  return <p className="text-xs leading-relaxed text-slate-400">{t(text)}</p>;
}

const linkBtn = 'inline-flex h-9 items-center rounded-md bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-500';

/** The same deploy and allow steps for both ways of getting the script. */
function DeploySteps({ from, preset }: { from: number; preset: boolean }) {
  return (
    <>
      <StepCard n={from} title='Press "Deploy" > "New deployment" at the top right'>
        <Hint text={preset ? '"Web app", "Execute as: Me" and "Who has access: Anyone" are already chosen. Check them and press "Deploy".' : 'Next to "Select type", press the gear and choose "Web app". Check "Execute as: Me" and "Who has access: Anyone", then press "Deploy".'} />
      </StepCard>
      <StepCard n={from + 1} title='Press "Authorize access" and allow'>
        <Hint text='Choose your school account. If Google says the app is not verified, press "Advanced" > "Go to ... (unsafe)" > "Allow". The script only works in your own Drive.' />
      </StepCard>
      <StepCard n={from + 2} title='Copy the "Web app" URL and paste it below'>
        <Hint text='It starts with https://script.google.com/macros/s/ and ends with /exec. If the window closed, open "Deploy" > "Manage deployments" to see it.' />
      </StepCard>
    </>
  );
}

/** Steps to install the connection script once (leader). */
export function ScriptSteps() {
  const t = useT();
  const [manual, setManual] = useState(!SCRIPT_TEMPLATE_URL);
  return (
    <div className="space-y-2">
      {!manual ? (
        <ol className="space-y-2">
          <StepCard n={1} title="Open the template and make your own copy">
            <a href={SCRIPT_TEMPLATE_URL} target="_blank" rel="noreferrer" className={linkBtn}>
              {t('Open the template')}
            </a>
            <Hint text='On the Overview page, press "Make a copy" (two squares icon). Your copy opens in a new tab. If a Google introduction page opens instead, sign in with your school account and open the template again.' />
          </StepCard>
          <DeploySteps from={2} preset />
        </ol>
      ) : (
        <ol className="space-y-2">
          <StepCard n={1} title="Make a new script project">
            <div className="flex flex-wrap gap-2">
              <CopyButton text={BRIDGE_SCRIPT} label="Copy connection script" className={linkBtn} />
              <a href="https://script.google.com/home/projects/create" target="_blank" rel="noreferrer" className={`${btnCls} inline-flex h-9 items-center`}>
                {t('Open script.google.com')}
              </a>
            </div>
            <Hint text="In the new project, delete the code that is there, paste the copied script and press Save (Ctrl+S)." />
          </StepCard>
          <DeploySteps from={2} preset={false} />
        </ol>
      )}
      {SCRIPT_TEMPLATE_URL && (
        <button type="button" className="text-xs text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline" onClick={() => setManual(!manual)}>
          {manual ? t('Use the template instead') : t('The template does not open? Install by copying the code')}
        </button>
      )}
      <p className="text-[11px] text-slate-500">
        {t('Only once: one script serves all your teams. If "Anyone" is missing, ask the school Google admin to allow public web apps.')}
      </p>
    </div>
  );
}

/** Pulls the web app address out of whatever was pasted (Google's deploy dialog text included). */
export function extractBridgeUrl(text: string): string {
  const m = /https:\/\/script\.google\.com(?:\/a\/macros\/[A-Za-z0-9.-]+|\/macros)\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/(?:exec|dev)/.exec(text);
  return m ? m[0] : text.trim();
}

export type BridgeCheck = 'idle' | 'checking' | 'ok' | 'shape' | TeamFailure;

/** Checks a pasted connection address as soon as it looks complete. */
export function useBridgeCheck(url: string): BridgeCheck {
  const [state, setState] = useState<BridgeCheck>('idle');
  useEffect(() => {
    if (!url) return setState('idle');
    if (!isBridgeUrl(url)) return setState('shape');
    let live = true;
    setState('checking');
    const timer = setTimeout(() => {
      ping(normalizeBridgeUrl(url))
        .then(() => live && setState('ok'))
        .catch((err) => live && setState(err instanceof TeamError ? { code: err.code, detail: err.detail } : { code: 'network', detail: '' }));
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [url]);
  return state;
}

export function BridgeCheckView({ state }: { state: BridgeCheck }) {
  const t = useT();
  if (state === 'idle') return null;
  if (state === 'checking') return <p className="text-xs text-slate-400">{t('Checking the connection')}</p>;
  if (state === 'ok') return <p className="text-sm font-medium text-emerald-300">✓ {t('The connection script answers.')}</p>;
  if (state === 'shape') return <p className="text-xs text-amber-300">{t('Paste the whole Web app URL: it starts with https://script.google.com/macros/s/ and ends with /exec.')}</p>;
  return <TeamAlert failure={state} />;
}

export function minutesText(sec: number, t: TFn): string {
  const m = Math.round(sec / 60);
  if (sec > 0 && m === 0) return t('under 1 min');
  if (m < 60) return t('{m} min', { m });
  return t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 });
}

export function dateText(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function timeText(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export const bigInput =
  'h-10 w-full rounded-md border border-slate-700 bg-slate-900 px-3 text-sm text-slate-100 outline-none focus:border-blue-500 disabled:opacity-40';
export const bigPrimary =
  'h-10 rounded-md bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-400';
export const bigBtn =
  'h-10 rounded-md border border-slate-700 bg-slate-900 px-4 text-sm text-slate-200 hover:border-blue-500 disabled:opacity-40';
