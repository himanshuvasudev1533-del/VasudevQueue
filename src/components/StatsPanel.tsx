import { useState } from 'react';
import type { QueueStatistics } from '../types/queue';

interface StatsPanelProps {
  statistics: QueueStatistics;
  disabled: boolean;
  onResetQueue: (mode: 'clear_active' | 'reset_all_today') => Promise<boolean>;
}

export function StatsPanel({
  statistics,
  disabled,
  onResetQueue,
}: StatsPanelProps) {
  const [confirmMode, setConfirmMode] = useState<
    null | 'clear_active' | 'reset_all_today'
  >(null);

  async function handleReset(mode: 'clear_active' | 'reset_all_today') {
    if (confirmMode !== mode) {
      setConfirmMode(mode);
      return;
    }
    await onResetQueue(mode);
    setConfirmMode(null);
  }

  return (
    <section className="stats-card" aria-label="Daily queue statistics">
      <div className="stats-head">
        <h3>Aaj ki Queue Statistics ({statistics.queue_date || 'Aaj'})</h3>
        <div className="reset-controls">
          <button
            type="button"
            className={confirmMode === 'clear_active' ? 'danger-btn' : 'subtle-btn'}
            disabled={disabled}
            onClick={() => handleReset('clear_active')}
          >
            {confirmMode === 'clear_active'
              ? 'Pakka waiting clear karein?'
              : 'Waiting Clear Karein'}
          </button>
          <button
            type="button"
            className={confirmMode === 'reset_all_today' ? 'danger-btn' : 'subtle-btn'}
            disabled={disabled}
            onClick={() => handleReset('reset_all_today')}
          >
            {confirmMode === 'reset_all_today'
              ? 'Pakka aaj ke sab tokens reset karein?'
              : 'Full Day Reset'}
          </button>
          {confirmMode && (
            <button
              type="button"
              className="subtle-btn"
              onClick={() => setConfirmMode(null)}
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      <div className="stats-grid">
        <div className="stat-box">
          <div className="stat-val">{statistics.total_registered}</div>
          <div className="stat-lbl">Kul Register</div>
        </div>
        <div className="stat-box">
          <div className="stat-val">{statistics.waiting_count}</div>
          <div className="stat-lbl">Waiting</div>
        </div>
        <div className="stat-box">
          <div className="stat-val">{statistics.in_consultation_count}</div>
          <div className="stat-lbl">Abhi Andar</div>
        </div>
        <div className="stat-box">
          <div className="stat-val">{statistics.completed_count}</div>
          <div className="stat-lbl">Dekhe Gaye</div>
        </div>
        <div className="stat-box">
          <div className="stat-val">{statistics.avg_wait_minutes} min</div>
          <div className="stat-lbl">Ausat Wait</div>
        </div>
        <div className="stat-box">
          <div className="stat-val">{statistics.max_wait_minutes} min</div>
          <div className="stat-lbl">Sabse Zyada Wait</div>
        </div>
      </div>
    </section>
  );
}
