import { useT } from '../../i18n';
import { useTeam } from '../../team/teamStore';

/** The signed-in team's name, shown next to the app icon; nothing without a team. */
export function TeamName({ className = '' }: { className?: string }) {
  const t = useT();
  const name = useTeam((s) =>
    s.device.role === 'leader' ? (s.device.leader?.teamName ?? '') : s.device.role === 'member' ? (s.device.member?.teamName ?? '') : '',
  );
  if (!name) return null;
  return (
    <span
      className={`min-w-0 shrink truncate rounded-md border border-sky-800/70 bg-sky-950/50 px-2 py-0.5 text-xs font-semibold text-sky-200 ${className}`}
      title={t('Team: {name}', { name })}
    >
      {name}
    </span>
  );
}
