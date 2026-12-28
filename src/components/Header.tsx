import type { HospitalSettings, SyncStatus, UserRole } from '../types/queue';
import { splitHospitalName } from '../utils/branding';
import { ConnectionBadge } from './ConnectionBadge';

interface HeaderProps {
  settings: HospitalSettings;
  clockText: string;
  soundEnabled: boolean;
  isTv: boolean;
  role: UserRole | null;
  syncStatus: SyncStatus;
  onToggleSound: () => void;
  onToggleTvMode: () => void;
  onOpenWifiTvModal: () => void;
  onLogout: () => void;
}

export function Header({
  settings,
  clockText,
  soundEnabled,
  isTv,
  role,
  syncStatus,
  onToggleSound,
  onToggleTvMode,
  onOpenWifiTvModal,
  onLogout,
}: HeaderProps) {
  const { title, subtitle } = splitHospitalName(settings.hospital_name);
  const canSwitchNormalMode = role === 'staff';

  return (
    <header>
      <img className="logo" src="/logo.png" alt="Vasudev Hospital logo" />
      <div className="brand">
        <h1>{title}</h1>
        <small>{subtitle}</small>
      </div>
      <b id="clock">{clockText}</b>
      {role && <ConnectionBadge syncStatus={syncStatus} />}
      <div className="header-actions">
        <button id="sound" type="button" onClick={onToggleSound}>
          {soundEnabled ? 'Awaaz chalu hai' : 'Awaaz chalu karein'}
        </button>
        {canSwitchNormalMode && (
          <>
            <button id="tvbtn" type="button" onClick={onToggleTvMode}>
              {isTv ? 'Normal mode' : 'TV mode'}
            </button>
            {!isTv && (
              <button
                type="button"
                className="subtle-btn"
                onClick={onOpenWifiTvModal}
              >
                Wi-Fi TV jodein
              </button>
            )}
          </>
        )}
        {role && !isTv && (
          <button type="button" className="subtle-btn" onClick={onLogout}>
            Sign out
          </button>
        )}
      </div>
    </header>
  );
}
