import { lazy, StrictMode, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { useShallow } from 'zustand/react/shallow';
import './index.css';
import App from './App';
import { PlayerApp } from './components/player/PlayerApp';
import { EntryScreen } from './components/entry/EntryScreen';
import { IntroVideoOverlay, disableIntroVideoPermanently, enableIntroVideo, isIntroVideoDisabled } from './components/entry/IntroVideoOverlay';
import { PLAYER_ONLY } from './mobile/playerMode';
import { engine } from './audio/engine';
import { setUpInstalledApp } from './pwa';
import { useTeam } from './team/teamStore';
import { clearInviteFromLocation, inviteFromLocation } from './team/links';

const MemberApp = lazy(() => import('./components/member/MemberApp').then((m) => ({ default: m.MemberApp })));

/** Invite in the address at start-up, read once (the address is cleaned right away). */
const startInvite = inviteFromLocation();
if (startInvite) clearInviteFromLocation();

/**
 * Picks the screen by this device's team role:
 * no role -> entry (leader or member), member -> practice screen,
 * leader -> sign-in, then the editor (phones: the playback screen),
 * no team -> the editor. An invite link always opens the join form.
 */
function Root() {
  const { role, unlocked, memberId } = useTeam(
    useShallow((s) => ({ role: s.device.role, unlocked: s.unlocked, memberId: s.device.member?.memberId ?? null })),
  );
  const [invite, setInvite] = useState(startInvite);
  const [introDisabled, setIntroDisabled] = useState(() => isIntroVideoDisabled());
  const [intro, setIntro] = useState<{ open: boolean; auto: boolean }>(() => ({
    open: !startInvite && role !== 'member' && !isIntroVideoDisabled(),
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
      setInvite(i);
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

  let content: ReactNode;
  if (invite || role === null || (role === 'leader' && !unlocked)) {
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
