import { useEffect, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../i18n';
import { useTeam } from '../../team/teamStore';
import { parseInvite, type Invite } from '../../team/links';
import { bigBtn, bigInput, bigPrimary, BridgeCheckView, extractBridgeUrl, ScriptSteps, TeamAlert, useBridgeCheck, type BridgeCheck } from '../team/teamUi';

/**
 * First screen on a device that has no role yet: team leader or team member.
 * Also the leader's sign-in (name + 4-digit key) and the member's join form
 * when the app is opened from an invite link.
 */

type Step = 'choose' | 'leaderLogin' | 'leaderNew' | 'leaderExisting' | 'leaderFromInvite' | 'memberPaste' | 'join';

function Card({ children, onBack }: { children: ReactNode; onBack?: () => void }) {
  const t = useT();
  return (
    <div className="flex h-full overflow-y-auto bg-[#0F172A]" style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="m-auto w-full max-w-md space-y-5 px-4 py-8">
        <div className="flex items-center gap-3">
          <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" className="h-11 w-11 rounded-xl" draggable={false} />
          <div>
            <div className="text-lg font-semibold text-slate-100">School Score Studio</div>
            <div className="text-xs text-slate-400">{t('Scores, practice and recordings for school ensembles')}</div>
          </div>
        </div>
        {onBack && (
          <button type="button" onClick={onBack} className="text-sm text-slate-400 hover:text-slate-200">
            {'‹ '}
            {t('Back')}
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  const t = useT();
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-slate-300">{t(label)}</span>
      {children}
      {hint && <span className="block text-[11px] text-slate-500">{t(hint)}</span>}
    </label>
  );
}

function PinInput({ value, onChange, label = '4-digit key', autoFocus }: { value: string; onChange: (v: string) => void; label?: string; autoFocus?: boolean }) {
  const t = useT();
  return (
    <input
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={4}
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
      aria-label={t(label)}
      className={`${bigInput} w-32 text-center font-mono tracking-[0.5em]`}
    />
  );
}

export function EntryScreen({
  invite,
  introDisabled = false,
  onToggleIntroDisabled,
  onOpenIntro,
}: {
  invite: Invite | null;
  introDisabled?: boolean;
  onToggleIntroDisabled?: (off: boolean) => void;
  onOpenIntro?: () => void;
}) {
  const t = useT();
  const { device, busy, failure } = useTeam(useShallow((s) => ({ device: s.device, busy: s.busy, failure: s.failure })));
  const team = useTeam.getState();
  const [step, setStep] = useState<Step>(() => (invite ? 'join' : device.role === 'leader' && device.leader ? 'leaderLogin' : 'choose'));
  const [inv, setInv] = useState<Invite | null>(invite);
  const go = (s: Step) => {
    team.clearFailure();
    setStep(s);
  };

  if (step === 'join' && inv) return <JoinStep invite={inv} onBack={() => (setInv(null), go('choose'))} onLeader={() => go('leaderFromInvite')} />;
  if (step === 'leaderFromInvite' && inv) return <LeaderExisting invite={inv} onBack={() => go('join')} />;
  if (step === 'memberPaste') return <MemberPaste onBack={() => go('choose')} onInvite={(i) => (setInv(i), go('join'))} />;
  if (step === 'leaderLogin' && device.leader)
    return <LeaderLogin onOther={() => go('choose')} onOtherLeader={() => go('leaderExisting')} onNewLeader={() => go('leaderNew')} />;
  if (step === 'leaderNew') return <LeaderNew onBack={() => go('choose')} onExisting={() => go('leaderExisting')} />;
  if (step === 'leaderExisting') return <LeaderExisting onBack={() => go('choose')} />;

  return (
    <Card>
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => go(device.leader ? 'leaderLogin' : 'leaderNew')}
          className="block w-full rounded-xl border border-slate-700 bg-slate-800/60 p-4 text-left hover:border-blue-500"
        >
          <div className="text-base font-semibold text-slate-100">{t('Start as team leader')}</div>
          <div className="mt-1 text-xs text-slate-400">{t('Make scores, hand out songs and parts, and check practice and recordings.')}</div>
        </button>
        <button
          type="button"
          onClick={() => go('memberPaste')}
          className="block w-full rounded-xl border border-slate-700 bg-slate-800/60 p-4 text-left hover:border-blue-500"
        >
          <div className="text-base font-semibold text-slate-100">{t('Join as team member')}</div>
          <div className="mt-1 text-xs text-slate-400">{t('Open the invite link from your team leader, practise your part, record and send it.')}</div>
        </button>
      </div>
      {busy === null && failure && <TeamAlert failure={failure} />}
      <button type="button" onClick={() => team.chooseRole('solo')} className="text-sm text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline">
        {t('Use without a team (scores only)')}
      </button>
      <div className="mt-2 border-t border-slate-800/80 pt-5">
        <div className="mb-2.5 text-xs font-medium text-slate-400">{t('Usage guide')}</div>
        <div className="flex flex-wrap gap-2.5">
          <a
            href={`${import.meta.env.BASE_URL}tutorial.html`}
            className="min-w-[180px] flex-1 break-normal rounded-xl border border-slate-700/80 bg-slate-800/40 px-4 py-3 text-left transition-colors hover:border-blue-500 hover:bg-slate-800/70"
          >
            <div className="text-sm font-semibold text-slate-100">{t('Tutorial')}</div>
            <div className="mt-0.5 text-xs text-slate-400">{t('Interactive guide for every feature')}</div>
          </a>
          <a
            href={`${import.meta.env.BASE_URL}tutorial-simple.html`}
            className="min-w-[180px] flex-1 break-normal rounded-xl border border-slate-700/80 bg-slate-800/40 px-4 py-3 text-left transition-colors hover:border-blue-500 hover:bg-slate-800/70"
          >
            <div className="text-sm font-semibold text-slate-100">{t('Quick tutorial')}</div>
            <div className="mt-0.5 text-xs text-slate-400">{t('Core workflow at a glance')}</div>
          </a>
        </div>
        {onOpenIntro && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2.5">
            <button
              type="button"
              onClick={onOpenIntro}
              className="text-left transition-colors hover:text-sky-300"
            >
              <div className="text-sm font-semibold text-slate-100">{t('Intro video')}</div>
              <div className="text-xs text-slate-400">{t('10-second overview of School Score Studio')}</div>
            </button>
            {onToggleIntroDisabled && (
              <label className="flex cursor-pointer items-center gap-2 whitespace-nowrap text-xs text-slate-400 hover:text-slate-200">
                <input
                  type="checkbox"
                  checked={introDisabled}
                  onChange={(e) => onToggleIntroDisabled(e.target.checked)}
                  className="h-3.5 w-3.5 accent-blue-500"
                />
                {t('Permanently hide intro video on first visit')}
              </label>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

/** An invite link opened on a device signed in to another team: sign out first, or stay. */
export function SwitchTeamNotice({ teamName, onStay, onSignOut }: { teamName: string; onStay: () => void; onSignOut: () => void }) {
  const t = useT();
  return (
    <Card>
      <div className="space-y-4">
        <div className="space-y-1">
          <div className="text-xs text-slate-400">{t('Signed in to')}</div>
          <div className="text-xl font-semibold text-slate-100">{teamName || t('Team')}</div>
        </div>
        <p className="break-normal text-sm leading-relaxed text-slate-300">
          {t('This device is signed in to another team. To open this invite, sign out of {team} first.', { team: teamName || t('Team') })}
        </p>
        <button type="button" className={`${bigPrimary} w-full`} onClick={onStay}>
          {t('Continue with {team}', { team: teamName || t('Team') })}
        </button>
        <button type="button" className={`${bigBtn} w-full`} onClick={onSignOut}>
          {t('Sign out and open the invite')}
        </button>
      </div>
    </Card>
  );
}

function LeaderLogin({
  onOther,
  onOtherLeader,
  onNewLeader,
}: {
  onOther: () => void;
  onOtherLeader: () => void;
  onNewLeader: () => void;
}) {
  const t = useT();
  const { leader, busy, failure } = useTeam(useShallow((s) => ({ leader: s.device.leader!, busy: s.busy, failure: s.failure })));
  const [name, setName] = useState(leader.leaderName);
  const [pin, setPin] = useState('');
  const submit = async () => {
    if (pin.length !== 4 || !name.trim()) return;
    const ok = await useTeam.getState().leaderLogin(name, pin);
    if (!ok) setPin('');
  };
  return (
    <Card>
      <div className="space-y-1">
        <div className="text-xs text-slate-400">{t('Team leader')}</div>
        <div className="text-xl font-semibold text-slate-100">{leader.teamName}</div>
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Leader name">
          <input value={name} onChange={(e) => setName(e.target.value)} className={bigInput} autoComplete="off" maxLength={30} />
        </Field>
        <Field label="4-digit key">
          <PinInput value={pin} onChange={setPin} autoFocus />
        </Field>
        {failure && <TeamAlert failure={failure} />}
        <button type="submit" className={`${bigPrimary} w-full`} disabled={busy !== null || pin.length !== 4 || !name.trim()}>
          {busy ? t('Checking') : t('Sign in')}
        </button>
      </form>
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <button type="button" onClick={onOtherLeader} className="break-normal text-slate-400 hover:text-slate-200">
          {t('Sign in to another team')}
        </button>
        <button type="button" onClick={onNewLeader} className="break-normal text-slate-400 hover:text-slate-200">
          {t('New team')}
        </button>
        <button type="button" onClick={onOther} className="break-normal text-slate-400 hover:text-slate-200">
          {t('Another team or role')}
        </button>
      </div>
    </Card>
  );
}

function ConnectionField({ value, onChange, check }: { value: string; onChange: (v: string) => void; check: BridgeCheck }) {
  return (
    <div className="space-y-1.5">
      <Field label="Connection script address (Web app URL)">
        <input
          value={value}
          onChange={(e) => onChange(extractBridgeUrl(e.target.value))}
          className={`${bigInput} ${check === 'ok' ? 'border-emerald-600' : ''}`}
          placeholder="https://script.google.com/macros/s/…/exec"
          autoComplete="off"
        />
      </Field>
      <BridgeCheckView state={check} />
    </div>
  );
}

function FolderField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Team folder link" hint="Make a folder for this team in your Google Drive, open it and copy the address bar (Share > Copy link also works). The folder does not need to be shared.">
      <input value={value} onChange={(e) => onChange(e.target.value.trim())} className={bigInput} placeholder="https://drive.google.com/drive/folders/…" autoComplete="off" />
    </Field>
  );
}

function LeaderNew({ onBack, onExisting }: { onBack: () => void; onExisting: () => void }) {
  const t = useT();
  const { busy, failure, savedBridge } = useTeam(useShallow((s) => ({ busy: s.busy, failure: s.failure, savedBridge: s.device.bridgeUrl })));
  const [n, setN] = useState(1);
  const [teamName, setTeamName] = useState('');
  const [leaderName, setLeaderName] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [bridge, setBridge] = useState(savedBridge);
  const check = useBridgeCheck(bridge);
  const [guide, setGuide] = useState(!savedBridge);
  const [folder, setFolder] = useState('');
  const step1 = teamName.trim() && leaderName.trim() && pin.length === 4 && pin === pin2;
  return (
    <Card onBack={n === 1 ? onBack : () => setN(n - 1)}>
      <div className="text-base font-semibold text-slate-100">
        {t('New team')} <span className="text-sm font-normal text-slate-400">({n}/3)</span>
      </div>
      {n === 1 && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (step1) setN(2);
          }}
        >
          <Field label="Team name">
            <input value={teamName} onChange={(e) => setTeamName(e.target.value)} className={bigInput} maxLength={40} placeholder={t('e.g. School orchestra')} autoFocus />
          </Field>
          <Field label="Leader name" hint="You sign in with this name and the key.">
            <input value={leaderName} onChange={(e) => setLeaderName(e.target.value)} className={bigInput} maxLength={30} autoComplete="off" />
          </Field>
          <div className="flex flex-wrap gap-4">
            <Field label="4-digit key">
              <PinInput value={pin} onChange={setPin} />
            </Field>
            <Field label="Key again">
              <PinInput value={pin2} onChange={setPin2} label="Key again" />
            </Field>
          </div>
          {pin2.length === 4 && pin !== pin2 && <p className="text-xs text-red-300">{t('The two keys differ.')}</p>}
          <button type="submit" className={`${bigPrimary} w-full`} disabled={!step1}>
            {t('Next')}
          </button>
          <button type="button" onClick={onExisting} className="block text-sm text-slate-400 hover:text-slate-200">
            {t('Sign in to a team I made (on another device)')}
          </button>
        </form>
      )}
      {n === 2 && (
        <div className="space-y-3">
          <div className="text-sm font-medium text-slate-200">{t('Connection script (once)')}</div>
          <p className="text-xs text-slate-400">
            {t('Team members send recordings to your Google Drive through a small script you install once. Skip this when you already have the address.')}
          </p>
          {guide ? (
            <ScriptSteps />
          ) : (
            <button type="button" className="text-xs text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline" onClick={() => setGuide(true)}>
              {t('This device remembers your script. Show the install steps')}
            </button>
          )}
          <ConnectionField value={bridge} onChange={setBridge} check={check} />
          <button type="button" className={`${bigPrimary} w-full`} disabled={check !== 'ok'} onClick={() => setN(3)}>
            {t('Next')}
          </button>
        </div>
      )}
      {n === 3 && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void useTeam.getState().createTeam({ bridgeUrl: bridge, folder, teamName, leaderName, pin });
          }}
        >
          <FolderField value={folder} onChange={setFolder} />
          <p className="text-[11px] text-slate-500">{t('Each song you save from the app gets its own folder inside the team folder.')}</p>
          {failure && <TeamAlert failure={failure} />}
          <button type="submit" className={`${bigPrimary} w-full`} disabled={busy !== null || !folder}>
            {busy ? t('Making the team') : t('Make the team')}
          </button>
        </form>
      )}
    </Card>
  );
}

function LeaderExisting({ onBack, invite: invite0 = null }: { onBack: () => void; invite?: Invite | null }) {
  const t = useT();
  const { busy, failure, savedBridge } = useTeam(useShallow((s) => ({ busy: s.busy, failure: s.failure, savedBridge: s.device.bridgeUrl })));
  // Usual way: the team's invite link already says where the team is, so only name and key are left.
  const [manual, setManual] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [invite, setInvite] = useState<Invite | null>(invite0);
  const [teamName, setTeamName] = useState<string | null>(null);
  const [bridge, setBridge] = useState(savedBridge);
  const check = useBridgeCheck(manual ? bridge : '');
  const [folder, setFolder] = useState('');
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  useEffect(() => {
    setTeamName(null);
    if (!invite) return;
    let live = true;
    // Only to show which team this is; an old invite (key renewed) still signs in.
    void useTeam
      .getState()
      .teamInfo(invite)
      .then((n) => {
        if (!live) return;
        setTeamName(n);
        useTeam.getState().clearFailure();
      });
    return () => {
      live = false;
    };
  }, [invite]);
  const where = manual ? !!bridge && !!folder : !!invite;
  const ok = where && !!name.trim() && pin.length === 4;
  const linkBad = !!linkText.trim() && !parseInvite(linkText);
  return (
    <Card onBack={onBack}>
      <div className="text-base font-semibold text-slate-100">{t('Sign in to a team I made')}</div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          if (manual) void useTeam.getState().connectLeader({ bridgeUrl: bridge, folder, leaderName: name, pin });
          else if (invite) void useTeam.getState().connectLeader({ bridgeUrl: invite.bridgeUrl, folder: invite.teamId, leaderName: name, pin });
        }}
      >
        {manual ? (
          <>
            <ConnectionField value={bridge} onChange={setBridge} check={check} />
            <FolderField value={folder} onChange={setFolder} />
          </>
        ) : invite ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-slate-700 bg-slate-800/60 p-3">
            <div className="min-w-0">
              <div className="text-xs text-slate-400">{t('Team')}</div>
              <div className="truncate text-base font-semibold text-slate-100">{teamName || t('Team from the invite link')}</div>
            </div>
            {!invite0 && (
              <button type="button" className="shrink-0 text-xs text-slate-400 hover:text-slate-200" onClick={() => (setInvite(null), setLinkText(''))}>
                {t('Change')}
              </button>
            )}
          </div>
        ) : (
          <Field
            label="The team's invite link"
            hint="Paste the invite link you sent to your members (e.g. from your chat). It tells the app where your team is; your name and key do the rest."
          >
            <input
              value={linkText}
              onChange={(e) => {
                setLinkText(e.target.value);
                const i = parseInvite(e.target.value);
                if (i) setInvite(i);
              }}
              className={bigInput}
              placeholder={t('Invite link')}
              autoComplete="off"
              autoFocus
            />
          </Field>
        )}
        {linkBad && !invite && !manual && <p className="text-xs text-red-300">{t('That is not an invite link of this app.')}</p>}
        <Field label="Leader name">
          <input value={name} onChange={(e) => setName(e.target.value)} className={bigInput} maxLength={30} autoComplete="off" autoFocus={!!invite0} />
        </Field>
        <Field label="4-digit key">
          <PinInput value={pin} onChange={setPin} />
        </Field>
        {failure && <TeamAlert failure={failure} />}
        <button type="submit" className={`${bigPrimary} w-full`} disabled={busy !== null || !ok}>
          {busy ? t('Checking') : t('Sign in')}
        </button>
      </form>
      {!invite0 && (
        <button
          type="button"
          className="text-xs text-slate-400 underline-offset-2 hover:text-slate-200 hover:underline"
          onClick={() => (useTeam.getState().clearFailure(), setManual(!manual))}
        >
          {manual ? t('Use the invite link instead') : t('No invite link? Use the connection script address and team folder link')}
        </button>
      )}
    </Card>
  );
}

function MemberPaste({ onBack, onInvite }: { onBack: () => void; onInvite: (i: Invite) => void }) {
  const t = useT();
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  return (
    <Card onBack={onBack}>
      <div className="text-base font-semibold text-slate-100">{t('Join as team member')}</div>
      <p className="text-sm text-slate-300">{t('Open the invite link your team leader sent. Or paste it here.')}</p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const i = parseInvite(text);
          if (i) onInvite(i);
          else setBad(true);
        }}
      >
        <input value={text} onChange={(e) => (setText(e.target.value), setBad(false))} className={bigInput} placeholder={t('Invite link')} autoFocus />
        {bad && <p className="text-xs text-red-300">{t('That is not an invite link of this app.')}</p>}
        <button type="submit" className={`${bigPrimary} w-full`} disabled={!text.trim()}>
          {t('Next')}
        </button>
      </form>
    </Card>
  );
}

function JoinStep({ invite, onBack, onLeader }: { invite: Invite; onBack: () => void; onLeader: () => void }) {
  const t = useT();
  const { busy, failure, current } = useTeam(useShallow((s) => ({ busy: s.busy, failure: s.failure, current: s.device.member })));
  const [teamName, setTeamName] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [name, setName] = useState('');
  useEffect(() => {
    let live = true;
    void useTeam
      .getState()
      .teamInfo(invite)
      .then((n) => {
        if (!live) return;
        setTeamName(n);
        setChecked(true);
      });
    return () => {
      live = false;
    };
  }, [invite]);
  const sameTeam = current?.teamId === invite.teamId;
  return (
    <Card onBack={onBack}>
      {!checked && <p className="text-sm text-slate-400">{t('Checking the invite')}</p>}
      {checked && teamName === null && failure && <TeamAlert failure={failure} />}
      {checked && teamName !== null && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void useTeam.getState().join(invite, name.trim());
          }}
        >
          <div className="space-y-1">
            <div className="text-xs text-slate-400">{t('Invite to')}</div>
            <div className="text-xl font-semibold text-slate-100">{teamName}</div>
          </div>
          {sameTeam && (
            <div className="space-y-2 rounded-md border border-slate-700 bg-slate-800/60 p-3 text-sm text-slate-300">
              <p>{t('This device is already in this team as {name}.', { name: current!.name })}</p>
              <button type="button" className={bigBtn} onClick={() => useTeam.getState().chooseRole('member')}>
                {t('Continue as {name}', { name: current!.name })}
              </button>
            </div>
          )}
          <Field label="My name" hint="The name your team leader sees, e.g. 3-2 Minji (violin).">
            <input value={name} onChange={(e) => setName(e.target.value)} className={bigInput} maxLength={20} autoComplete="nickname" autoFocus={!sameTeam} />
          </Field>
          {failure && <TeamAlert failure={failure} />}
          <button type="submit" className={`${bigPrimary} w-full`} disabled={busy !== null || !name.trim()}>
            {busy ? t('Joining') : t('Join the team')}
          </button>
        </form>
      )}
      {checked && (
        <button type="button" onClick={onLeader} className="block text-sm text-slate-400 hover:text-slate-200">
          {t('I am the team leader: sign in with my name and key')}
        </button>
      )}
    </Card>
  );
}
