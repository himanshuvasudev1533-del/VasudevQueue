import { describe, expect, it, vi } from 'vitest';
import { QueueApiClient } from '../src/services/apiClient';
import { QueueSyncService } from '../src/services/syncService';
import type { QueueSnapshot, SyncStatus } from '../src/types/queue';

function makeSnapshot(version: number, names: string[]): QueueSnapshot {
  const now = 1_760_000_000_000 + version * 1000;
  return {
    version,
    last_updated: now,
    server_time: now,
    queue_date: '2026-12-28',
    doctors: [{ doctor_id: '1', doctor_name: 'Dr Varun Agrawal', is_active: true }],
    patients: names.map((name, idx) => ({
      patient_id: `p_${idx + 1}`,
      patient_name: name,
      token_number: idx + 1,
      doctor_id: '1',
      queue_date: '2026-12-28',
      status: 'waiting',
      added_at: now - 60000,
      called_at: null,
      completed_at: null,
    })),
    settings: {
      hospital_name: 'Vasudev Multispeciality Hospital & Research Centre, Raipur',
      ambulance_number: '79870 25114',
      helpdesk_number: '90390 33712',
      language: 'hi-Latn',
    },
    statistics: {
      queue_date: '2026-12-28',
      total_registered: names.length,
      waiting_count: names.length,
      in_consultation_count: 0,
      completed_count: 0,
      removed_count: 0,
      avg_wait_minutes: 0,
      max_wait_minutes: 1,
      per_doctor: [],
    },
  };
}

describe('QueueSyncService', () => {
  it('skips UI snapshot updates when version is unchanged, and prevents stale responses from overwriting newer state', async () => {
    const snapshots: QueueSnapshot[] = [];
    const statuses: SyncStatus[] = [];

    let resolveSlowPoll: ((res: Response) => void) | null = null;
    let pollStep = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            status: 'ok',
            code: 200,
            version: 5,
            last_updated: Date.now(),
            server_time: Date.now(),
            queue_date: '2026-12-28',
          })
        );
      }

      pollStep++;
      if (pollStep === 1) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            code: 200,
            unchanged: false,
            ...makeSnapshot(2, ['Asha']),
          })
        );
      }
      if (pollStep === 2) {
        // Unchanged check at version 2
        return new Response(
          JSON.stringify({
            status: 'ok',
            code: 200,
            unchanged: true,
            version: 2,
            last_updated: 1_760_000_002_000,
            server_time: 1_760_000_003_000,
            queue_date: '2026-12-28',
          })
        );
      }
      if (pollStep === 3) {
        // Slow stale response returning version 2 AFTER mutation bumps to 5
        return new Promise<Response>((resolve) => {
          resolveSlowPoll = resolve;
        });
      }
      // Fresh full snapshot at version 5
      expect(url).toContain('full=1');
      return new Response(
        JSON.stringify({
          status: 'ok',
          code: 200,
          unchanged: false,
          ...makeSnapshot(5, ['Asha', 'Vikram']),
        })
      );
    });

    const apiClient = new QueueApiClient({
      scriptUrl: 'https://script.google.com/macros/s/test/exec',
      fetchImpl: mockFetch,
    });

    const sync = new QueueSyncService({
      apiClient,
      token: 'staff-token',
      role: 'staff',
      pollIntervalMs: 60000,
      onSnapshot: (s) => snapshots.push(s),
      onStatusChange: (st) => statuses.push(st),
      onUnauthorized: () => {},
    });

    sync.start();
    await vi.waitFor(() => expect(snapshots).toHaveLength(1));
    expect(snapshots[0].patients.map((p) => p.patient_name)).toEqual(['Asha']);

    // Unchanged poll should NOT trigger another snapshot callback
    await sync.pollNow(false);
    expect(snapshots).toHaveLength(1);

    // Start slow poll #3
    const slowPromise = sync.pollNow(false);
    await vi.waitFor(() => expect(resolveSlowPoll).not.toBeNull());

    // Run mutation which aborts slow poll and fetches version 5
    await sync.runMutation(() =>
      apiClient.addPatient({
        token: 'staff-token',
        patientName: 'Vikram',
        doctorId: '1',
      })
    );
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1].version).toBe(5);

    // Even if slow poll resolved late with stale version 2, state stays at version 5
    resolveSlowPoll!(
      new Response(
        JSON.stringify({
          status: 'ok',
          code: 200,
          unchanged: false,
          ...makeSnapshot(2, ['Asha']),
        })
      )
    );
    await slowPromise;

    expect(snapshots).toHaveLength(2);
    expect(snapshots[1].patients.map((p) => p.patient_name)).toEqual([
      'Asha',
      'Vikram',
    ]);
    expect(statuses.at(-1)?.connectionState).toBe('connected');
    sync.stop();
  });

  it('recovers automatically after network interruption and fetches a complete snapshot', async () => {
    const snapshots: QueueSnapshot[] = [];
    const statuses: SyncStatus[] = [];
    let callCount = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      callCount++;
      const url = input.toString();
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            code: 200,
            unchanged: false,
            ...makeSnapshot(1, ['Initial']),
          })
        );
      }
      if (callCount === 2) {
        throw new Error('Network down');
      }
      // After recovery, SyncService MUST request full=1
      expect(url).toContain('full=1');
      return new Response(
        JSON.stringify({
          status: 'ok',
          code: 200,
          unchanged: false,
          ...makeSnapshot(4, ['Initial', 'Recovered']),
        })
      );
    });

    const apiClient = new QueueApiClient({
      scriptUrl: 'https://script.google.com/macros/s/test/exec',
      fetchImpl: mockFetch,
    });

    const sync = new QueueSyncService({
      apiClient,
      token: 'tv-token',
      role: 'tv',
      pollIntervalMs: 60000,
      onSnapshot: (s) => snapshots.push(s),
      onStatusChange: (st) => statuses.push(st),
      onUnauthorized: () => {},
    });

    sync.start();
    await vi.waitFor(() => expect(snapshots).toHaveLength(1));

    // Poll #2 fails -> reconnecting
    await sync.pollNow(false);
    expect(statuses.at(-1)?.connectionState).toBe('reconnecting');

    // Poll #3 recovers with full=1 snapshot
    await sync.pollNow(false);
    expect(statuses.at(-1)?.connectionState).toBe('connected');
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1].patients.map((p) => p.patient_name)).toEqual([
      'Initial',
      'Recovered',
    ]);
    sync.stop();
  });
});
