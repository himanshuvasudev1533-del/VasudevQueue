import type { HospitalSettings } from '../types/queue';

interface TopBannerProps {
  settings: HospitalSettings;
}

export function TopBanner({ settings }: TopBannerProps) {
  return (
    <div className="top">
      <span className="b247">24×7</span>
      <b>Ambulance {settings.ambulance_number}</b>
      <span>Help desk {settings.helpdesk_number}</span>
    </div>
  );
}
