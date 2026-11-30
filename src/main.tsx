import { lazy, StrictMode, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { useShallow } from 'zustand/react/shallow';
import './index.css';
import App from './App';
import { PlayerApp } from './components/player/PlayerApp';
import { EntryScreen, SwitchTeamNotice } from './components/entry/EntryScreen';
import { IntroVideoOverlay, disableIntroVideoPermanently, enableIntroVideo, isIntroVideoDisabled } from './components/entry/IntroVideoOverlay';
import { PLAYER_ONLY } from './mobile/playerMode';
import { engine } from './audio/engine';
import { setUpInstalledApp } from './pwa';
import { useTeam } from './team/teamStore';
import { clearInviteFromLocation, inviteFromLocation, type Invite } from './team/links';
import { flushPractice } from './team/practice';

const MemberApp = lazy(() => import('./components/member/MemberApp').then((m) => ({ default: m.MemberApp })));

/** Invite in the address at start-up, read once (the address is cleaned right away). */
const startInvite = inviteFromLocation();
if (startInvite) clearInviteFromLocation();

/**
 * Picks the screen by this device's team role:
 * no role -> entry (leader or member), member -> practice screen,
 * leader -> sign-in, then the editor (phones: the playback screen),
 * no team -> the editor. The device stays in its team between visits, so
 * the app opens it without a link. An invite link opens the join form, except
 * for the team this device is already in (opens it) or while signed in to
 * another team (asks to sign out first).
 */
/** The team this device is signed in to right now (member, or a signed-in leader), if any. */
function currentTeam(): { teamId: string; teamName: string } | null {
  const { device, unlocked } = useTeam.getState();
  if (device.role === 'member' && device.member) return device.member;
  if (device.role === 'leader' && unlocked && device.leader) return device.leader;
  return null;
}

/** An invite to the team this device is already in just opens that team. */
function inviteForDevice(inv: Invite | null): Invite | null {
  return inv && currentTeam()?.teamId === inv.teamId ? null : inv;
}

function signOutCurrentTeam() {
  const s = useTeam.getState();
  if (s.device.role === 'member') {
    engine.halt();
    void flushPractice();
    s.leaveMemberTeam();
  } else if (s.device.role === 'leader') s.signOutLeader();
}

function Root() {
  const { role, unlocked, memberId } = useTeam(
    useShallow((s) => ({ role: s.device.role, unlocked: s.unlocked, memberId: s.device.member?.memberId ?? null })),
  );
  const [invite, setInvite] = useState(() => inviteForDevice(startInvite));
  const [introDisabled, setIntroDisabled] = useState(() => isIntroVideoDisabled());
  const [intro, setIntro] = useState<{ open: boolean; auto: boolean }>(() => ({
    open: !startInvite && role !== 'member' && !(role === 'leader' && unlocked) && !isIntroVideoDisabled(),
    auto: true,
  }));
  // An invite link opened while the app is already running (same tab, installed app).
  useEffect(() => {
    const onHash = () => {
      const i = inviteFromLocation();
      if (!i) return;
      clearInviteFromLocation();
      const d = useTeam.getState().device;
      start.current = { role: d.role, memberId: d.member?.memberId ?? null };
      setInvite(inviteForDevice(i));
      setIntro({ open: false, auto: false });
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  // Joining (or choosing to continue) closes the invite form.
  const start = useRef({ role, memberId });
  useEffect(() => {
    if (role !== start.current.role || memberId !== start.current.memberId) setInvite(null);
  }, [role, memberId]);

  // Signed in to another team: switching teams needs a sign-out first.
  const current = invite ? currentTeam() : null;

  let content: ReactNode;
  if (invite && current) {
    content = (
      <SwitchTeamNotice
        teamName={current.teamName}
        onStay={() => setInvite(null)}
        onSignOut={() => {
          signOutCurrentTeam();
          const d = useTeam.getState().device;
          start.current = { role: d.role, memberId: d.member?.memberId ?? null };
        }}
      />
    );
  } else if (invite || role === null || (role === 'leader' && !unlocked)) {
    content = (
      <EntryScreen
        key={`${role ?? 'none'}-${invite?.joinKey ?? ''}`}
        invite={invite}
        introDisabled={introDisabled}
        onToggleIntroDisabled={(off) => {
          if (off) disableIntroVideoPermanently();
          else enableIntroVideo();
          setIntroDisabled(off);
        }}
        onOpenIntro={() => setIntro({ open: true, auto: false })}
      />
    );
  } else if (role === 'member') {
    content = (
      <Suspense fallback={<div className="h-full bg-[#0F172A]" />}>
        <MemberApp />
      </Suspense>
    );
  } else {
    // Phones: playback-only screen; the editor is for computers and tablets.
    content = PLAYER_ONLY ? <PlayerApp /> : <App />;
  }

  return (
    <>
      {content}
      {intro.open && (
        <IntroVideoOverlay
          initialMuted={!intro.auto}
          autoOpen={intro.auto}
          onClose={(permanentlyDisabled) => {
            if (permanentlyDisabled) setIntroDisabled(true);
            setIntro({ open: false, auto: false });
          }}
        />
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

// Default guide SoundFont, fetched in the background after the first render.
engine.autoLoadGuide();

// Desktop install: offline cache (production builds) and files opened with the installed app.
setUpInstalledApp();
