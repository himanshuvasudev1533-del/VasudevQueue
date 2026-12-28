import { useState, type FormEvent } from 'react';
import type { UserRole } from '../types/queue';

interface AuthGateProps {
  isTvRoute: boolean;
  isConfigured: boolean;
  initialError?: string;
  onLogin: (passcode: string, role: UserRole) => Promise<unknown>;
  onPairTv: (pairCode: string) => Promise<unknown>;
}

type AuthMode = 'staff' | 'tv-pair' | 'tv-passcode';

export function AuthGate({
  isTvRoute,
  isConfigured,
  initialError = '',
  onLogin,
  onPairTv,
}: AuthGateProps) {
  const [mode, setMode] = useState<AuthMode>(
    isTvRoute ? 'tv-pair' : 'staff'
  );
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const val = secret.trim();
    if (!val) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'tv-pair') {
        await onPairTv(val);
      } else if (mode === 'tv-passcode') {
        await onLogin(val, 'tv');
      } else {
        await onLogin(val, 'staff');
      }
      setSecret('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Login nahi ho saka. Dobara try karein.'
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="auth-card" aria-label="Hospital Authorization">
      <h2>{isTvRoute ? 'TV Display Connect Karein' : 'Hospital Queue Sign In'}</h2>

      {!isConfigured && (
        <p className="auth-error" role="alert">
          VITE_GOOGLE_SCRIPT_URL set nahi hai. Vercel ya `.env` mein Apps Script Web App URL dalein.
        </p>
      )}

      <div className="auth-tabs" role="tablist">
        {!isTvRoute && (
          <button
            type="button"
            className={mode === 'staff' ? 'main' : 'subtle-btn'}
            onClick={() => {
              setMode('staff');
              setSecret('');
              setError('');
            }}
          >
            Reception / Staff
          </button>
        )}
        <button
          type="button"
          className={mode === 'tv-pair' ? 'main' : 'subtle-btn'}
          onClick={() => {
            setMode('tv-pair');
            setSecret('');
            setError('');
          }}
        >
          TV Pairing Code
        </button>
        <button
          type="button"
          className={mode === 'tv-passcode' ? 'main' : 'subtle-btn'}
          onClick={() => {
            setMode('tv-passcode');
            setSecret('');
            setError('');
          }}
        >
          TV Passcode
        </button>
      </div>

      <form className="auth-form" onSubmit={handleSubmit}>
        <label htmlFor="auth-secret">
          {mode === 'staff' && 'Staff Passcode dalein (Clinic PC)'}
          {mode === 'tv-pair' && 'Receptionist se mila 6-digit TV Pairing Code dalein'}
          {mode === 'tv-passcode' && 'Read-only TV Access Code dalein'}
        </label>
        <input
          id="auth-secret"
          type={mode === 'tv-pair' ? 'text' : 'password'}
          value={secret}
          onChange={(e) =>
            setSecret(
              mode === 'tv-pair' ? e.target.value.toUpperCase() : e.target.value
            )
          }
          placeholder={
            mode === 'tv-pair' ? 'e.g. A7K9P2' : 'Passcode'
          }
          autoComplete="off"
          required
          disabled={!isConfigured || busy}
        />
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <button
          type="submit"
          className="main"
          disabled={!isConfigured || busy || !secret.trim()}
        >
          {busy ? 'Check ho raha hai…' : mode === 'staff' ? 'Queue kholein' : 'Read-Only TV Chalu Karein'}
        </button>
      </form>
      <p style={{ marginTop: '0.75rem', color: 'var(--mut)', fontSize: '0.9rem' }}>
        Patient records private hain. Bina authorized session ke data access band hai.
      </p>
    </section>
  );
}
