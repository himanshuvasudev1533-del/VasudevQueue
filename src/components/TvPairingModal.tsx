import { useState } from 'react';

interface TvPairingModalProps {
  tvUrl: string;
  onGenerateCode: () => Promise<{ pairCode: string; expiresAt: number }>;
  onOpenHdmiTv: () => void;
  onClose: () => void;
}

export function TvPairingModal({
  tvUrl,
  onGenerateCode,
  onOpenHdmiTv,
  onClose,
}: TvPairingModalProps) {
  const [pairCode, setPairCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleGenerate() {
    setBusy(true);
    setError('');
    try {
      const res = await onGenerateCode();
      setPairCode(res.pairCode);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Pairing code generate nahi hua.'
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Wi-Fi and HDMI TV Setup">
      <div className="modal-card">
        <h3 style={{ padding: 0, marginBottom: '0.5rem' }}>
          HDMI aur Wi-Fi TV Setup (Read-Only)
        </h3>
        <p>
          1. <b>HDMI TV:</b> Niche button dabayein, nayi window TV screen par drag karein aur <b>F11</b> dabayein.
        </p>
        <p style={{ marginTop: '0.5rem' }}>
          2. <b>Wi-Fi Smart TV:</b> TV browser mein yeh address kholein:
        </p>
        <p style={{ wordBreak: 'break-all', fontWeight: 700, color: 'var(--blue)' }}>
          {tvUrl}
        </p>
        <p style={{ marginTop: '0.5rem' }}>
          TV par login ke liye 5 minute ka one-time pairing code banayein:
        </p>

        {pairCode && <div className="pair-code-box">{pairCode}</div>}
        {error && <p className="auth-error">{error}</p>}

        <div className="btns" style={{ marginTop: '1rem' }}>
          <button type="button" className="subtle-btn" onClick={onOpenHdmiTv}>
            HDMI TV Window Kholein
          </button>
          <button
            type="button"
            className="main"
            disabled={busy}
            onClick={handleGenerate}
          >
            {busy ? 'Ban raha hai…' : 'Naya Pairing Code Banayein'}
          </button>
          <button type="button" onClick={onClose}>
            Band karein
          </button>
        </div>
      </div>
    </div>
  );
}
