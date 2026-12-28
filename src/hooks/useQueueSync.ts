import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, QueueApiClient, generateRequestId } from '../services/apiClient';
import { QueueSpeechService } from '../services/speechService';
import { QueueSyncService } from '../services/syncService';
import type {
  AuthSession,
  Doctor,
  HospitalSettings,
  Patient,
  QueueSnapshot,
  QueueStatistics,
  SyncStatus,
  UserRole,
} from '../types/queue';
import { DEFAULT_DOCTORS, DEFAULT_SETTINGS } from '../utils/branding';

const STAFF_SESSION_KEY = 'vasudev_staff_session_v1';
const TV_SESSION_KEY = 'vasudev_tv_session_v1';
const TV_CHANNEL_NAME = 'vasudev_queue_tv_bridge_v1';

function readStoredSession(isTvRoute: boolean): AuthSession | null {
  try {
    const primaryKey = isTvRoute ? TV_SESSION_KEY : STAFF_SESSION_KEY;
    const raw =
      (isTvRoute
        ? localStorage.getItem(primaryKey)
        : sessionStorage.getItem(primaryKey)) || null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (
      !parsed?.token ||
      !parsed?.role ||
      !parsed?.expires_at ||
      Date.now() >= parsed.expires_at
    ) {
      if (isTvRoute) localStorage.removeItem(primaryKey);
      else sessionStorage.removeItem(primaryKey);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredSession(session: AuthSession | null, isTvRoute: boolean): void {
  try {
    const key = session?.role === 'tv' || isTvRoute ? TV_SESSION_KEY : STAFF_SESSION_KEY;
    const storage =
      session?.role === 'tv' || isTvRoute ? localStorage : sessionStorage;
    if (!session) {
      localStorage.removeItem(TV_SESSION_KEY);
      sessionStorage.removeItem(STAFF_SESSION_KEY);
      return;
    }
    storage.setItem(key, JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}

function buildEmptyStats(doctors: Doctor[]): QueueStatistics {
  return {
    queue_date: '',
    total_registered: 0,
    waiting_count: 0,
    in_consultation_count: 0,
    completed_count: 0,
    removed_count: 0,
    avg_wait_minutes: 0,
    max_wait_minutes: 0,
    per_doctor: doctors.map((d) => ({
      doctor_id: d.doctor_id,
      doctor_name: d.doctor_name,
      waiting_count: 0,
      with_count: 0,
      done_count: 0,
      removed_count: 0,
      total_registered: 0,
      latest_token: 0,
    })),
  };
}

export interface UseQueueSyncOptions {
  apiClient: QueueApiClient;
  speechService: QueueSpeechService;
  isTvRoute: boolean;
  pollIntervalMs?: number;
}

export function useQueueSync({
  apiClient,
  speechService,
  isTvRoute,
  pollIntervalMs = 2500,
}: UseQueueSyncOptions) {
  const [session, setSession] = useState<AuthSession | null>(() =>
    readStoredSession(isTvRoute)
  );
  const [snapshot, setSnapshot] = useState<QueueSnapshot | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({
    connectionState: 'connecting',
    version: 0,
    lastUpdated: null,
    lastSyncedAt: null,
    retryAttempt: 0,
    errorMessage: '',
    serverTimeOffsetMs: 0,
  });
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const [soundEnabled, setSoundEnabled] = useState(false);

  const syncRef = useRef<QueueSyncService | null>(null);
  const pendingRequestRef = useRef<Record<string, string>>({});

  // Receive HDMI TV read-only session from parent receptionist window via BroadcastChannel
  useEffect(() => {
    if (!isTvRoute || session || typeof BroadcastChannel === 'undefined') {
      return;
    }
    const channel = new BroadcastChannel(TV_CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; session?: AuthSession };
      if (data?.type === 'TV_SESSION' && data.session?.role === 'tv') {
        writeStoredSession(data.session, true);
        setSession(data.session);
      }
    };
    channel.postMessage({ type: 'REQUEST_TV_SESSION' });
    return () => channel.close();
  }, [isTvRoute, session]);

  // Start SyncService whenever authenticated session changes
  useEffect(() => {
    if (!session) {
      syncRef.current?.stop();
      syncRef.current = null;
      setSnapshot(null);
      return;
    }

    const service = new QueueSyncService({
      apiClient,
      token: session.token,
      role: session.role,
      pollIntervalMs,
      onSnapshot: (next) => {
        setSnapshot(next);
        speechService.processSnapshot(next.patients, next.doctors, next.queue_date);
      },
      onStatusChange: (nextStatus) => {
        setSyncStatus(nextStatus);
      },
      onUnauthorized: (msg) => {
        writeStoredSession(null, isTvRoute);
        setSession(null);
        setActionMessage(msg || 'Session expire ho gaya. Dobara sign in karein.');
      },
    });

    syncRef.current = service;
    service.start();

    return () => {
      service.stop();
      if (syncRef.current === service) {
        syncRef.current = null;
      }
    };
  }, [apiClient, isTvRoute, pollIntervalMs, session, speechService]);

  const loginWithPasscode = useCallback(
    async (passcode: string, role: UserRole) => {
      setActionMessage('');
      const res = await apiClient.login(passcode, role);
      if (!res.session) {
        throw new ApiError('Session response missing.', { code: 500 });
      }
      writeStoredSession(res.session, role === 'tv' || isTvRoute);
      setSession(res.session);
      return res.session;
    },
    [apiClient, isTvRoute]
  );

  const pairTvWithCode = useCallback(
    async (pairCode: string) => {
      setActionMessage('');
      const res = await apiClient.pairTv(pairCode);
      if (!res.session) {
        throw new ApiError('TV session response missing.', { code: 500 });
      }
      writeStoredSession(res.session, true);
      setSession(res.session);
      return res.session;
    },
    [apiClient]
  );

  const logout = useCallback(async () => {
    const token = session?.token;
    writeStoredSession(null, isTvRoute);
    setSession(null);
    setSnapshot(null);
    setActionMessage('');
    if (soundEnabled) {
      speechService.setEnabled(false);
      setSoundEnabled(false);
    }
    if (token) {
      try {
        await apiClient.logout(token);
      } catch {
        // Ignore network errors during logout
      }
    }
  }, [apiClient, isTvRoute, session, soundEnabled, speechService]);

  const generateTvPairCode = useCallback(async () => {
    if (!session || session.role !== 'staff') {
      throw new ApiError('Sirf staff TV pairing code bana sakte hain.', {
        code: 403,
        errorCode: 'FORBIDDEN',
      });
    }
    const res = await apiClient.createTvPairCode(session.token);
    return {
      pairCode: res.pair_code ?? '',
      expiresAt: res.expires_at ?? Date.now() + 300000,
    };
  }, [apiClient, session]);

  const openHdmiTvWindow = useCallback(async () => {
    const tvUrl = `${window.location.origin}/tv`;
    const popup = window.open(tvUrl, 'vasudev_tv', 'width=1280,height=720');
    if (session?.role === 'staff' && typeof BroadcastChannel !== 'undefined') {
      try {
        const pairRes = await apiClient.createTvPairCode(session.token);
        if (pairRes.pair_code) {
          const authRes = await apiClient.pairTv(pairRes.pair_code);
          if (authRes.session) {
            const channel = new BroadcastChannel(TV_CHANNEL_NAME);
            const sendSession = () =>
              channel.postMessage({ type: 'TV_SESSION', session: authRes.session });
            channel.onmessage = (ev: MessageEvent) => {
              if ((ev.data as { type?: string })?.type === 'REQUEST_TV_SESSION') {
                sendSession();
              }
            };
            sendSession();
            setTimeout(sendSession, 600);
            setTimeout(() => channel.close(), 5000);
          }
        }
      } catch {
        // Popup falls back to TV login / pairing code prompt
      }
    }
    return popup;
  }, [apiClient, session]);

  const runAction = useCallback(
    async (
      dedupKey: string,
      fn: (requestId: string) => Promise<{ version?: number }>
    ): Promise<boolean> => {
      if (!syncRef.current || !session || session.role !== 'staff') return false;
      if (actionBusy) return false;

      const reqId =
        pendingRequestRef.current[dedupKey] ?? generateRequestId(dedupKey);
      pendingRequestRef.current[dedupKey] = reqId;

      setActionBusy(true);
      setActionMessage('');
      try {
        await syncRef.current.runMutation(() => fn(reqId));
        delete pendingRequestRef.current[dedupKey];
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.code === 409) {
          // Concurrency conflict -> refresh latest snapshot cleanly and clear pending key
          delete pendingRequestRef.current[dedupKey];
          void syncRef.current.pollNow(true);
        }
        setActionMessage(
          err instanceof Error
            ? err.message
            : 'Save nahi hua. Internet aur server check karein.'
        );
        return false;
      } finally {
        setActionBusy(false);
      }
    },
    [actionBusy, session]
  );

  const addPatient = useCallback(
    async (patientName: string, doctorId: string) => {
      if (!session) return false;
      return runAction(`add:${doctorId}:${patientName.trim()}`, (reqId) =>
        apiClient.addPatient({
          token: session.token,
          patientName,
          doctorId,
          clientRequestId: reqId,
        })
      );
    },
    [apiClient, runAction, session]
  );

  const callNext = useCallback(
    async (
      doctorId: string,
      opts?: {
        patientId?: string;
        expectedCurrentId?: string | null;
        expectedNextId?: string | null;
      }
    ) => {
      if (!session) return false;
      return runAction(
        `next:${doctorId}:${opts?.expectedCurrentId ?? 'none'}:${opts?.patientId ?? opts?.expectedNextId ?? 'none'}`,
        (reqId) =>
          apiClient.callNext({
            token: session.token,
            doctorId,
            patientId: opts?.patientId,
            expectedCurrentId: opts?.expectedCurrentId,
            expectedNextId: opts?.expectedNextId,
            clientRequestId: reqId,
          })
      );
    },
    [apiClient, runAction, session]
  );

  const recallPatient = useCallback(
    async (doctorId: string, patientId?: string) => {
      if (!session) return false;
      return runAction(`recall:${doctorId}:${patientId ?? ''}`, (reqId) =>
        apiClient.recallPatient({
          token: session.token,
          doctorId,
          patientId,
          clientRequestId: reqId,
        })
      );
    },
    [apiClient, runAction, session]
  );

  const removePatient = useCallback(
    async (patientId: string) => {
      if (!session) return false;
      return runAction(`remove:${patientId}`, (reqId) =>
        apiClient.removePatient({
          token: session.token,
          patientId,
          clientRequestId: reqId,
        })
      );
    },
    [apiClient, runAction, session]
  );

  const updatePatient = useCallback(
    async (params: {
      patientId: string;
      patientName?: string;
      doctorId?: string;
    }) => {
      if (!session) return false;
      return runAction(`update:${params.patientId}`, (reqId) =>
        apiClient.updatePatient({
          token: session.token,
          patientId: params.patientId,
          patientName: params.patientName,
          doctorId: params.doctorId,
          clientRequestId: reqId,
        })
      );
    },
    [apiClient, runAction, session]
  );

  const resetQueue = useCallback(
    async (mode: 'clear_active' | 'reset_all_today' = 'clear_active', doctorId?: string) => {
      if (!session) return false;
      return runAction(`reset:${mode}:${doctorId ?? 'all'}`, (reqId) =>
        apiClient.resetQueue({
          token: session.token,
          mode,
          doctorId,
          clientRequestId: reqId,
        })
      );
    },
    [apiClient, runAction, session]
  );

  const toggleSound = useCallback(() => {
    if (!speechService.isSupported()) {
      setActionMessage('Is browser mein awaaz nahi chalti.');
      return;
    }
    const next = !soundEnabled;
    const enabled = speechService.setEnabled(next);
    setSoundEnabled(enabled);
  }, [soundEnabled, speechService]);

  const doctors: Doctor[] = snapshot?.doctors.length
    ? snapshot.doctors
    : DEFAULT_DOCTORS;
  const patients: Patient[] = snapshot?.patients ?? [];
  const settings: HospitalSettings = snapshot?.settings ?? DEFAULT_SETTINGS;
  const statistics: QueueStatistics = useMemo(
    () => snapshot?.statistics ?? buildEmptyStats(doctors),
    [doctors, snapshot]
  );

  const ready = Boolean(session && snapshot !== null);
  const isReadOnly = !session || session.role === 'tv' || isTvRoute;

  return {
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
    setActionMessage,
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
    refreshNow: () => syncRef.current?.pollNow(true),
  };
}
