import { beforeEach, describe, expect, it } from 'vitest';
import { createGasHarness, type GasVmContext } from './helpers/gasHarness';

describe('Google Apps Script Backend (Code.gs)', () => {
  let gas: GasVmContext;
  let staffToken: string;
  let tvToken: string;

  const parseRes = (res: { getContent: () => string }) =>
    JSON.parse(res.getContent()) as Record<string, unknown>;

  const post = (body: Record<string, unknown>) =>
    parseRes(
      gas.doPost({
        postData: { contents: JSON.stringify(body), type: 'text/plain' },
      })
    );

  const get = (parameter: Record<string, string>) =>
    parseRes(gas.doGet({ parameter }));

  beforeEach(() => {
    gas = createGasHarness();
    gas.setupDatabase(undefined, 'clinic-staff-123', 'tv-view-456');

    const staffLogin = post({
      action: 'login',
      role: 'staff',
      passcode: 'clinic-staff-123',
    });
    expect(staffLogin.status).toBe('ok');
    staffToken = (staffLogin.session as { token: string }).token;

    const tvLogin = post({
      action: 'login',
      role: 'tv',
      passcode: 'tv-view-456',
    });
    expect(tvLogin.status).toBe('ok');
    tvToken = (tvLogin.session as { token: string }).token;
  });

  it('creates all 4 Google Sheets with exact headers and seeds Vasudev Hospital defaults', () => {
    const doctors = gas.spreadsheet.getSheetByName('Doctors');
    const patients = gas.spreadsheet.getSheetByName('Patients');
    const events = gas.spreadsheet.getSheetByName('QueueEvents');
    const settings = gas.spreadsheet.getSheetByName('Settings');

    expect(doctors?.rows[0]).toEqual(['doctor_id', 'doctor_name', 'is_active']);
    expect(patients?.rows[0]).toEqual([
      'patient_id',
      'patient_name',
      'token_number',
      'doctor_id',
      'queue_date',
      'status',
      'added_at',
      'called_at',
      'completed_at',
    ]);
    expect(events?.rows[0]).toEqual([
      'event_id',
      'patient_id',
      'doctor_id',
      'event_type',
      'event_timestamp',
    ]);
    expect(settings?.rows[0]).toEqual([
      'hospital_name',
      'ambulance_number',
      'helpdesk_number',
      'language',
    ]);

    const docRes = get({ action: 'getDoctors', token: staffToken });
    expect(docRes.doctors).toEqual([
      { doctor_id: '1', doctor_name: 'Dr Varun Agrawal', is_active: true },
      { doctor_id: '2', doctor_name: 'Dr Nayna Goyal', is_active: true },
    ]);

    const qRes = get({ action: 'getQueue', token: staffToken });
    expect(qRes.settings).toEqual({
      hospital_name: 'Vasudev Multispeciality Hospital & Research Centre, Raipur',
      ambulance_number: '79870 25114',
      helpdesk_number: '90390 33712',
      language: 'hi-Latn',
    });
  });

  it('blocks unauthenticated endpoints and rejects patient names in URL query params', () => {
    const unauthQueue = get({ action: 'getQueue' });
    expect(unauthQueue.status).toBe('error');
    expect(unauthQueue.code).toBe(401);
    expect(unauthQueue.patients).toBeUndefined();

    const badToken = get({ action: 'getQueue', token: 'forged.token' });
    expect(badToken.code).toBe(401);

    const urlLeakAttempt = get({
      action: 'getQueue',
      token: staffToken,
      patient_name: 'Ramesh',
    });
    expect(urlLeakAttempt.code).toBe(400);
    expect(urlLeakAttempt.error).toBe('INVALID_QUERY_PARAM');

    // Health ping leaks zero patient records
    const health = get({ action: 'health' });
    expect(health.status).toBe('ok');
    expect(health.auth_required).toBe(true);
    expect(health.patients).toBeUndefined();
  });

  it('enforces strict read-only permissions for TV tokens and supports single-use TV pairing codes', () => {
    const pairCodeRes = post({ action: 'createTvPairCode', token: staffToken });
    expect(pairCodeRes.status).toBe('ok');
    const code = String(pairCodeRes.pair_code);

    const pairRes = post({ action: 'pairTv', pair_code: code });
    expect(pairRes.status).toBe('ok');
    const pairedToken = (pairRes.session as { token: string; role: string }).token;
    expect((pairRes.session as { role: string }).role).toBe('tv');

    // Single-use pairing code cannot be reused
    const reuseRes = post({ action: 'pairTv', pair_code: code });
    expect(reuseRes.code).toBe(401);

    // TV can read queue & stats
    expect(get({ action: 'getQueue', token: pairedToken }).status).toBe('ok');
    expect(get({ action: 'getStatistics', token: tvToken }).status).toBe('ok');

    // TV is blocked from every write action
    for (const action of [
      'addPatient',
      'updatePatient',
      'callNext',
      'recallPatient',
      'removePatient',
      'resetQueue',
      'createTvPairCode',
    ]) {
      const denied = post({
        action,
        token: pairedToken,
        doctor_id: '1',
        patient_name: 'Test',
      });
      expect(denied.code).toBe(403);
      expect(denied.error).toBe('FORBIDDEN_READ_ONLY');
    }
  });

  it('generates sequential tokens per doctor and day, deduplicates repeat requests, and blocks formula injection', () => {
    const p1 = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: 'Ramesh Verma',
      client_request_id: 'req-001',
    });
    const p2 = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: 'Suresh Sahu',
      client_request_id: 'req-002',
    });
    const p3 = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '2',
      patient_name: 'Anita Patel',
      client_request_id: 'req-003',
    });

    expect((p1.patient as { token_number: number }).token_number).toBe(1);
    expect((p2.patient as { token_number: number }).token_number).toBe(2);
    expect((p3.patient as { token_number: number }).token_number).toBe(1);

    // Duplicate retry with same client_request_id does NOT create a duplicate patient
    const dup = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: 'Ramesh Verma',
      client_request_id: 'req-001',
    });
    expect(dup.duplicate).toBe(true);
    expect((dup.patient as { token_number: number }).token_number).toBe(1);

    const queue = get({ action: 'getQueue', token: staffToken });
    expect((queue.patients as unknown[]).length).toBe(3);

    // Formula injection blocked
    const formula = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: '=IMPORTRANGE("evil")',
    });
    expect(formula.code).toBe(400);
    expect(formula.error).toBe('INVALID_CHARACTER');
  });

  it('prevents call-next race conditions when two receptionists click callNext concurrently', () => {
    const a1 = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: 'Patient One',
    });
    const a2 = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: 'Patient Two',
    });
    const pat1Id = (a1.patient as { patient_id: string }).patient_id;
    const pat2Id = (a2.patient as { patient_id: string }).patient_id;

    // Both Receptionist A and Receptionist B saw empty current and pat1Id next
    const callA = post({
      action: 'callNext',
      token: staffToken,
      doctor_id: '1',
      expected_current_id: null,
      expected_next_id: pat1Id,
    });
    expect(callA.status).toBe('ok');
    expect((callA.called_patient as { patient_id: string }).patient_id).toBe(pat1Id);

    // Stale Receptionist B attempt MUST fail with 409 instead of prematurely finishing Patient One!
    const callB = post({
      action: 'callNext',
      token: staffToken,
      doctor_id: '1',
      expected_current_id: null,
      expected_next_id: pat1Id,
    });
    expect(callB.code).toBe(409);
    expect(callB.error).toBe('QUEUE_STATE_CHANGED');

    const queue = get({ action: 'getQueue', token: staffToken });
    const list = queue.patients as Array<{ patient_id: string; status: string }>;
    expect(list.find((p) => p.patient_id === pat1Id)?.status).toBe('with');
    expect(list.find((p) => p.patient_id === pat2Id)?.status).toBe('waiting');
  });

  it('supports recallPatient, updatePatient, removePatient, resetQueue, getStatistics, and version-based unchanged checks', () => {
    const p1 = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: 'Kiran',
    });
    const p2 = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: 'Meena',
    });
    const pat1Id = (p1.patient as { patient_id: string }).patient_id;
    const pat2Id = (p2.patient as { patient_id: string }).patient_id;

    // Version check returns unchanged: true when since == version
    const initial = get({ action: 'getQueue', token: staffToken });
    const ver = String(initial.version);
    const pollSame = get({ action: 'getQueue', token: staffToken, since: ver });
    expect(pollSame.unchanged).toBe(true);
    expect(pollSame.patients).toBeUndefined();

    // Force full returns complete snapshot even at same version
    const pollFull = get({ action: 'getQueue', token: staffToken, since: ver, full: '1' });
    expect(pollFull.unchanged).toBe(false);
    expect((pollFull.patients as unknown[]).length).toBe(2);

    // Call next & recall
    post({ action: 'callNext', token: staffToken, doctor_id: '1' });
    const recall = post({ action: 'recallPatient', token: staffToken, doctor_id: '1', patient_id: pat1Id });
    expect(recall.status).toBe('ok');

    // Transfer waiting patient Meena from Doctor 1 to Doctor 2
    const upd = post({
      action: 'updatePatient',
      token: staffToken,
      patient_id: pat2Id,
      patient_name: 'Meena Sharma',
      doctor_id: '2',
    });
    expect(upd.status).toBe('ok');
    expect((upd.patient as { doctor_id: string; token_number: number }).doctor_id).toBe('2');
    expect((upd.patient as { token_number: number }).token_number).toBe(1);

    // Remove Meena
    const rem = post({ action: 'removePatient', token: staffToken, patient_id: pat2Id });
    expect(rem.status).toBe('ok');

    // Complete Kiran
    post({ action: 'callNext', token: staffToken, doctor_id: '1' });

    const stats = get({ action: 'getStatistics', token: staffToken });
    expect(stats.statistics).toMatchObject({
      total_registered: 2,
      waiting_count: 0,
      in_consultation_count: 0,
      completed_count: 1,
      removed_count: 1,
    });

    // Reset all today clears Patients for today so next token restarts at 1
    const resetRes = post({
      action: 'resetQueue',
      token: staffToken,
      mode: 'reset_all_today',
    });
    expect(resetRes.status).toBe('ok');
    const afterReset = post({
      action: 'addPatient',
      token: staffToken,
      doctor_id: '1',
      patient_name: 'Fresh Start',
    });
    expect((afterReset.patient as { token_number: number }).token_number).toBe(1);
  });

  it('rate-limits repeated failed login attempts and invalidates logged-out tokens', () => {
    for (let i = 0; i < 10; i++) {
      const bad = post({ action: 'login', role: 'staff', passcode: 'wrong' });
      expect(bad.code).toBe(401);
    }
    const locked = post({ action: 'login', role: 'staff', passcode: 'clinic-staff-123' });
    expect(locked.code).toBe(429);

    post({ action: 'logout', token: staffToken });
    const afterLogout = get({ action: 'getQueue', token: staffToken });
    expect(afterLogout.code).toBe(401);
  });
});
