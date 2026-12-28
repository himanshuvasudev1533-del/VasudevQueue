import { ApiError, QueueApiClient } from './apiClient';
import type {
  ConnectionState,
  QueueSnapshot,
  SyncStatus,
  UserRole,
} from '../types/queue';

export interface SyncServiceOptions {
  apiClient: QueueApiClient;
  token: string;
  role: UserRole;
  pollIntervalMs?: number;
  maxBackoffMs?: number;
  onSnapshot: (snapshot: QueueSnapshot) => void;
  onStatusChange: (status: SyncStatus) => void;
  onUnauthorized: (message: string) => void;
}

export class QueueSyncService {
  private readonly api: QueueApiClient;
  private readonly token: string;
  private readonly role: UserRole;
  private readonly pollIntervalMs: number;
  private readonly maxBackoffMs: number;
  private readonly onSnapshot: (snapshot: QueueSnapshot) => void;
  private readonly onStatusChange: (status: SyncStatus) => void;
  private readonly onUnauthorized: (message: string) => void;

  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private activePollController: AbortController | null = null;

  private currentVersion = 0;
  private currentQueueDate = '';
  private lastUpdated: number | null = null;
  private lastSyncedAt: number | null = null;
  private serverTimeOffsetMs = 0;

  private connectionState: ConnectionState = 'connecting';
  private retryAttempt = 0;
  private needsFullSnapshot = true;
  private errorMessage = '';

  private pollSeq = 0;
  private latestAppliedSeq = 0;
  private mutationEpoch = 0;
  private inFlightPollPromise: Promise<void> | null = null;

  private onlineHandler: (() => void) | null = null;
  private offlineHandler: (() => void) | null = null;
  private visibilityHandler: (() => void) | null = null;

  constructor(options: SyncServiceOptions) {
    this.api = options.apiClient;
    this.token = options.token;
    this.role = options.role;
    this.pollIntervalMs = options.pollIntervalMs ?? 2500;
    this.maxBackoffMs = options.maxBackoffMs ?? 10000;
    this.onSnapshot = options.onSnapshot;
    this.onStatusChange = options.onStatusChange;
    this.onUnauthorized = options.onUnauthorized;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.needsFullSnapshot = true;
    this.setStatus({
      connectionState: 'connecting',
      errorMessage: '',
    });
    this.attachBrowserListeners();
    void this.pollNow(true);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activePollController) {
      this.activePollController.abort();
      this.activePollController = null;
    }
    this.detachBrowserListeners();
  }

  getStatus(): SyncStatus {
    return {
      connectionState: this.connectionState,
      version: this.currentVersion,
      lastUpdated: this.lastUpdated,
      lastSyncedAt: this.lastSyncedAt,
      retryAttempt: this.retryAttempt,
      errorMessage: this.errorMessage,
      serverTimeOffsetMs: this.serverTimeOffsetMs,
    };
  }

  private attachBrowserListeners(): void {
    if (typeof window === 'undefined') return;
    this.onlineHandler = () => {
      this.needsFullSnapshot = true;
      this.retryAttempt = 0;
      void this.pollNow(true);
    };
    this.offlineHandler = () => {
      this.needsFullSnapshot = true;
      this.setStatus({
        connectionState: 'offline',
        errorMessage: 'Internet connection toot gaya hai. Reconnect ka intezaar…',
      });
    };
    this.visibilityHandler = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void this.pollNow(this.needsFullSnapshot);
      }
    };
    window.addEventListener('online', this.onlineHandler);
    window.addEventListener('offline', this.offlineHandler);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }
  }

  private detachBrowserListeners(): void {
    if (typeof window === 'undefined') return;
    if (this.onlineHandler) window.removeEventListener('online', this.onlineHandler);
    if (this.offlineHandler) window.removeEventListener('offline', this.offlineHandler);
    if (typeof document !== 'undefined' && this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
  }

  private scheduleNextPoll(): void {
    if (!this.running) return;
    if (this.timer) {
      clearTimeout(this.timer);
    }
    const delay =
      this.retryAttempt === 0
        ? this.pollIntervalMs
        : Math.min(
            this.maxBackoffMs,
            Math.round(this.pollIntervalMs * Math.pow(1.6, this.retryAttempt))
          );
    this.timer = setTimeout(() => {
      void this.pollNow(false);
    }, delay);
  }

  async pollNow(forceFull = false): Promise<void> {
    if (!this.running) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (forceFull) {
      this.needsFullSnapshot = true;
    }

    if (this.inFlightPollPromise) {
      if (forceFull) {
        if (this.activePollController) {
          this.activePollController.abort();
          this.activePollController = null;
        }
        this.inFlightPollPromise = null;
      } else {
        return this.inFlightPollPromise;
      }
    }

    const seq = ++this.pollSeq;
    const startMutationEpoch = this.mutationEpoch;
    const requestFull = this.needsFullSnapshot || this.currentVersion === 0;
    const controller = new AbortController();
    this.activePollController = controller;

    let task: Promise<void> | null = null;
    task = (async () => {
      try {
        const res = await this.api.getQueue({
          token: this.token,
          since: requestFull ? null : this.currentVersion,
          full: requestFull,
          signal: controller.signal,
        });

        if (!this.running) return;

        // Guard against out-of-order or pre-mutation stale responses
        if (seq < this.latestAppliedSeq) return;
        if (
          startMutationEpoch !== this.mutationEpoch &&
          res.version <= this.currentVersion
        ) {
          return;
        }
        if (
          this.currentVersion > 0 &&
          res.version < this.currentVersion &&
          res.queue_date === this.currentQueueDate
        ) {
          return;
        }

        this.latestAppliedSeq = seq;
        this.serverTimeOffsetMs = res.server_time - Date.now();
        this.lastSyncedAt = Date.now();
        this.retryAttempt = 0;
        this.needsFullSnapshot = false;

        const isSnapshotPayload =
          !res.unchanged &&
          Array.isArray(res.patients) &&
          Array.isArray(res.doctors) &&
          res.settings &&
          res.statistics;

        if (isSnapshotPayload) {
          this.currentVersion = res.version;
          this.lastUpdated = res.last_updated;
          this.currentQueueDate = res.queue_date;
          this.onSnapshot({
            version: res.version,
            last_updated: res.last_updated,
            server_time: res.server_time,
            queue_date: res.queue_date,
            doctors: res.doctors!,
            patients: res.patients!,
            settings: res.settings!,
            statistics: res.statistics!,
          });
        } else {
          // Version & date matched -> skip UI data update, only update health/clock
          this.currentVersion = Math.max(this.currentVersion, res.version);
          this.lastUpdated = res.last_updated;
          this.currentQueueDate = res.queue_date;
        }

        this.setStatus({
          connectionState: 'connected',
          errorMessage: '',
        });
      } catch (err) {
        if (!this.running) return;
        if (err instanceof ApiError && err.errorCode === 'ABORTED') {
          return;
        }
        if (err instanceof ApiError && err.code === 401) {
          this.running = false;
          this.setStatus({
            connectionState: 'unauthorized',
            errorMessage: err.message,
          });
          this.onUnauthorized(err.message);
          return;
        }

        this.needsFullSnapshot = true;
        this.retryAttempt += 1;
        const offline =
          typeof navigator !== 'undefined' && navigator.onLine === false;
        this.setStatus({
          connectionState: offline ? 'offline' : 'reconnecting',
          errorMessage:
            err instanceof Error
              ? err.message
              : 'Server se connection nahi. Dobara koshish ho rahi hai…',
        });
      } finally {
        if (this.activePollController === controller) {
          this.activePollController = null;
        }
        if (this.inFlightPollPromise === task) {
          this.inFlightPollPromise = null;
        }
        if (this.running) {
          this.scheduleNextPoll();
        }
      }
    })();

    this.inFlightPollPromise = task;
    return task;
  }

  /**
   * Coordinates mutations with polling so stale in-flight GETs cannot overwrite
   * a newer mutation result, then fetches a full authoritative snapshot.
   */
  async runMutation<T extends { version?: number }>(
    fn: () => Promise<T>
  ): Promise<T> {
    if (this.role !== 'staff') {
      throw new ApiError('TV display read-only hai. Badlav sirf receptionist kar sakte hain.', {
        code: 403,
        errorCode: 'FORBIDDEN_READ_ONLY',
      });
    }

    this.mutationEpoch += 1;
    if (this.activePollController) {
      this.activePollController.abort();
      this.activePollController = null;
    }

    const result = await fn();
    this.mutationEpoch += 1;
    if (typeof result.version === 'number' && result.version > this.currentVersion) {
      this.currentVersion = result.version;
    }
    this.needsFullSnapshot = true;
    await this.pollNow(true);
    return result;
  }

  private setStatus(
    patch: Partial<Pick<SyncStatus, 'connectionState' | 'errorMessage'>>
  ): void {
    if (patch.connectionState !== undefined) {
      this.connectionState = patch.connectionState;
    }
    if (patch.errorMessage !== undefined) {
      this.errorMessage = patch.errorMessage;
    }
    this.onStatusChange(this.getStatus());
  }
}
