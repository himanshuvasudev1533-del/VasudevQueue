import { useEffect, useMemo, useState } from 'react';
import { TopBanner } from './components/TopBanner';
import { Header } from './components/Header';
import { AuthGate } from './components/AuthGate';
import { AddPatientForm } from './components/AddPatientForm';
import { DoctorPanel } from './components/DoctorPanel';
import { StatsPanel } from './components/StatsPanel';
import { TvPairingModal } from './components/TvPairingModal';
import { Footer } from './components/Footer';
import { useClock } from './hooks/useClock';
import { useQueueSync } from './hooks/useQueueSync';
import { QueueApiClient } from './services/apiClient';
import { QueueSpeechService } from './services/speechService';
import './App.css';

function detectTvRoute(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.pathname === '/tv' || window.location.hash === '#tv'
  );
}

export interface AppProps {
  apiClient?: QueueApiClient;
  speechService?: QueueSpeechService;
  initialTvMode?: boolean;
  pollIntervalMs?: number;
}

export function App({
  apiClient: injectedClient,
  speechService: injectedSpeech,
  initialTvMode,
  pollIntervalMs = 2500,
}: AppProps) {
  const apiClient = useMemo(
    () => injectedClient ?? new QueueApiClient(),
    [injectedClient]
  );
  const speechService = useMemo(
    () => injectedSpeech ?? new QueueSpeechService(),
    [injectedSpeech]
  );

  const [isTvRoute, setIsTvRoute] = useState(
    () => initialTvMode ?? detectTvRoute()
  );
  const [showPairingModal, setShowPairingModal] = useState(false);

  const { nowMs, clockText } = useClock(5000);

  const {
    session,
    ready,
    isReadOnly,
    doctors,
    patients,
    settings,
    statistics,
    syncStatus,
    actionBusy,
    actionMessage,
    soundEnabled,
    loginWithPasscode,
    pairTvWithCode,
    logout,
    generateTvPairCode,
    openHdmiTvWindow,
    addPatient,
    callNext,
    recallPatient,
    removePatient,
    updatePatient,
    resetQueue,
    toggleSound,
  } = useQueueSync({
    apiClient,
    speechService,
    isTvRoute,
    pollIntervalMs,
  });

  const effectiveTvMode =
    isTvRoute || session?.role === 'tv';

  useEffect(() => {
    if (initialTvMode === undefined && typeof document !== 'undefined') {
      document.documentElement.classList.toggle('tv', effectiveTvMode);
    }
  }, [effectiveTvMode, initialTvMode]);

  useEffect(() => {
    const onHashOrPop = () => {
      if (initialTvMode === undefined) {
        setIsTvRoute(detectTvRoute());
      }
    };
    window.addEventListener('hashchange', onHashOrPop);
    window.addEventListener('popstate', onHashOrPop);
    return () => {
      window.removeEventListener('hashchange', onHashOrPop);
      window.removeEventListener('popstate', onHashOrPop);
    };
  }, [initialTvMode]);

  function handleToggleTvMode() {
    if (session?.role !== 'staff') return;
    if (effectiveTvMode) {
      if (window.location.hash === '#tv') {
        window.location.hash = '';
      }
      if (window.location.pathname === '/tv') {
        window.history.pushState({}, '', '/');
      }
      setIsTvRoute(false);
    } else {
      void openHdmiTvWindow();
    }
  }

  const tvUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/tv`
      : '/tv';

  const statusBanner = actionMessage
    ? actionMessage
    : !session
      ? ''
      : !ready && syncStatus.connectionState === 'connecting'
        ? 'Jud raha hai…'
        : syncStatus.errorMessage;

  return (
    <div className={`app-shell${effectiveTvMode ? ' tv' : ''}`}>
      <TopBanner settings={settings} />
      <Header
        settings={settings}
        clockText={clockText}
        soundEnabled={soundEnabled}
        isTv={effectiveTvMode}
        role={session?.role ?? null}
        syncStatus={syncStatus}
        onToggleSound={toggleSound}
        onToggleTvMode={handleToggleTvMode}
        onOpenWifiTvModal={() => setShowPairingModal(true)}
        onLogout={logout}
      />

      <main>
        {!session ? (
          <AuthGate
            isTvRoute={effectiveTvMode}
            isConfigured={apiClient.isConfigured()}
            initialError={actionMessage}
            onLogin={loginWithPasscode}
            onPairTv={pairTvWithCode}
          />
        ) : (
          <>
            <p id="msg" role="status">
              {statusBanner}
            </p>

            {!effectiveTvMode && !isReadOnly && (
              <AddPatientForm
                doctors={doctors}
                disabled={!ready || actionBusy}
                onAddPatient={addPatient}
              />
            )}

            <div className="docs" id="docs">
              {doctors.map((doctor) => (
                <DoctorPanel
                  key={doctor.doctor_id}
                  doctor={doctor}
                  allDoctors={doctors}
                  patients={patients}
                  ready={ready}
                  busy={actionBusy}
                  isTv={effectiveTvMode}
                  isReadOnly={isReadOnly}
                  nowMs={nowMs}
                  serverTimeOffsetMs={syncStatus.serverTimeOffsetMs}
                  onCallNext={callNext}
                  onRecall={recallPatient}
                  onRemove={removePatient}
                  onUpdate={updatePatient}
                />
              ))}
            </div>

            {!effectiveTvMode && !isReadOnly && (
              <StatsPanel
                statistics={statistics}
                disabled={!ready || actionBusy}
                onResetQueue={(mode) => resetQueue(mode)}
              />
            )}

            {!effectiveTvMode && (
              <Footer
                completedCount={statistics.completed_count}
                tvUrl={tvUrl}
              />
            )}
          </>
        )}
      </main>

      {showPairingModal && session?.role === 'staff' && (
        <TvPairingModal
          tvUrl={tvUrl}
          onGenerateCode={generateTvPairCode}
          onOpenHdmiTv={() => {
            void openHdmiTvWindow();
          }}
          onClose={() => setShowPairingModal(false)}
        />
      )}
    </div>
  );
}

export default App;
