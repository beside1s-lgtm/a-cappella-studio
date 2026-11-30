import { lazy, Suspense, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../i18n';
import { useTeam } from '../../team/teamStore';
import { CloudIcon, DownloadIcon } from '../icons';
import { useEditor } from '../../store/projectStore';
import { teamErrorTitle } from './teamUi';

// The team panel loads on first use.
const LeaderPanel = lazy(() => import('./LeaderPanel').then((m) => ({ default: m.LeaderPanel })));

/**
 * Header buttons by role. Leader: Team (panel) and Save to team folder.
 * No team: a button that goes back to the entry screen to make or join one.
 */
export function TeamButtons({ btnClass, labelClass, compact }: { btnClass: string; labelClass: string; compact?: boolean }) {
  const t = useT();
  const { role, busy, welcome } = useTeam(useShallow((s) => ({ role: s.device.role, busy: s.busy, welcome: s.welcome })));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (welcome) setOpen(true);
  }, [welcome]);
  const keep = (e: React.MouseEvent) => e.preventDefault();

  if (role !== 'leader') {
    return (
      <button
        type="button"
        onMouseDown={keep}
        onClick={() => useTeam.getState().chooseRole(null)}
        className={btnClass}
        title={t('Make a team or join one')}
        aria-label={t('Team')}
      >
        <CloudIcon size={compact ? 16 : 14} />
        <span className={labelClass}>{t('Team')}</span>
      </button>
    );
  }
  return (
    <>
      <button type="button" onMouseDown={keep} onClick={() => setOpen(true)} className={btnClass} title={t('Team: members, songs and settings')} aria-label={t('Team')}>
        <CloudIcon size={compact ? 16 : 14} />
        <span className={labelClass}>{t('Team')}</span>
      </button>
      {!compact && (
        <button
          type="button"
          onMouseDown={keep}
          onClick={async () => {
            if (await useTeam.getState().saveSong()) return;
            const f = useTeam.getState().failure;
            if (f) useEditor.getState().setStatus(t(teamErrorTitle(f.code)), 'warning');
          }}
          disabled={busy !== null}
          className={btnClass}
          title={t('Save this song to the team folder (the first save makes its own song folder)')}
          aria-label={t('Save to team folder')}
        >
          <DownloadIcon size={14} />
          <span className={labelClass}>{busy === 'saveSong' ? t('Saving') : t('Save to team folder')}</span>
        </button>
      )}
      {open && (
        <Suspense fallback={null}>
          <LeaderPanel initialTab={welcome ? 'settings' : 'members'} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
