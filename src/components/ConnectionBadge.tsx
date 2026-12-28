import type { SyncStatus } from '../types/queue';
import { formatSyncClock } from '../utils/time';

interface ConnectionBadgeProps {
  syncStatus: SyncStatus;
}

const LABEL_MAP: Record<SyncStatus['connectionState'], string> = {
  connecting: 'Jud raha hai…',
  connected: 'Live Sync',
  reconnecting: 'Dobara jud raha hai…',
  offline: 'Offline',
  unauthorized: 'Session band',
};

export function ConnectionBadge({ syncStatus }: ConnectionBadgeProps) {
  const { connectionState, lastSyncedAt, retryAttempt } = syncStatus;
  const label =
    connectionState === 'reconnecting' && retryAttempt > 0
      ? `Reconnect (${retryAttempt})…`
      : LABEL_MAP[connectionState];

  const title = lastSyncedAt
    ? `Aakhri sync: ${formatSyncClock(lastSyncedAt)} (v${syncStatus.version})`
    : 'Sync shuru ho raha hai';

  return (
    <span
      className={`conn-badge conn-${connectionState}`}
      title={title}
      aria-live="polite"
    >
      <span className="conn-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
