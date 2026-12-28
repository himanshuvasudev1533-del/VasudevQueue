/**
 * Vasudev Multispeciality Hospital & Research Centre - Patient Queue Backend
 * Google Apps Script Web App backed by a private Google Spreadsheet.
 *
 * Security model:
 * - Web App runs "Execute as: Me" so the spreadsheet stays private (never shared publicly).
 * - Zero patient data is exposed without a verified HMAC-signed session token.
 * - Receptionist (staff) vs Read-Only TV (tv) role separation is enforced server-side.
 * - All token generation and queue state transitions run under LockService.
 * - All inputs are validated and protected against spreadsheet formula injection.
 */

var SHEET_NAMES = {
  DOCTORS: 'Doctors',
  PATIENTS: 'Patients',
  EVENTS: 'QueueEvents',
  SETTINGS: 'Settings',
};

var HEADERS = {
  Doctors: ['doctor_id', 'doctor_name', 'is_active'],
  Patients: [
    'patient_id',
    'patient_name',
    'token_number',
    'doctor_id',
    'queue_date',
    'status',
    'added_at',
    'called_at',
    'completed_at',
  ],
  QueueEvents: [
    'event_id',
    'patient_id',
    'doctor_id',
    'event_type',
    'event_timestamp',
  ],
  Settings: [
    'hospital_name',
    'ambulance_number',
    'helpdesk_number',
    'language',
  ],
};

var VALID_STATUSES = {
  waiting: true,
  with: true,
  done: true,
  removed: true,
};

var STAFF_SESSION_TTL_SEC = 12 * 3600;
var TV_SESSION_TTL_SEC = 7 * 24 * 3600;
var TV_PAIR_TTL_SEC = 300;
var MAX_NAME_LENGTH = 40;
var LOCK_TIMEOUT_MS = 10000;
var MAX_LOGIN_FAILURES = 10;
var LOGIN_WINDOW_SEC = 300;

/**
 * Run once manually in the Apps Script Editor after attaching/linking SPREADSHEET_ID.
 * Creates all 4 required sheets with headers and seeds initial hospital data & random passcodes.
 */
function setupDatabase(spreadsheetIdOverride, staffPasscodeOverride, tvPasscodeOverride) {
  var props = PropertiesService.getScriptProperties();
  var ss = getSpreadsheet_(spreadsheetIdOverride);
  props.setProperty('SPREADSHEET_ID', ss.getId());

  ensureSheetWithHeaders_(ss, SHEET_NAMES.DOCTORS, HEADERS.Doctors);
  ensureSheetWithHeaders_(ss, SHEET_NAMES.PATIENTS, HEADERS.Patients);
  ensureSheetWithHeaders_(ss, SHEET_NAMES.EVENTS, HEADERS.QueueEvents);
  ensureSheetWithHeaders_(ss, SHEET_NAMES.SETTINGS, HEADERS.Settings);

  var doctorsSheet = ss.getSheetByName(SHEET_NAMES.DOCTORS);
  if (doctorsSheet.getLastRow() < 2) {
    doctorsSheet.getRange(2, 1, 2, 3).setValues([
      ['1', 'Dr Varun Agrawal', true],
      ['2', 'Dr Nayna Goyal', true],
    ]);
  }

  var settingsSheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (settingsSheet.getLastRow() < 2) {
    settingsSheet.getRange(2, 1, 1, 4).setValues([
      [
        'Vasudev Multispeciality Hospital & Research Centre, Raipur',
        '79870 25114',
        '90390 33712',
        'hi-Latn',
      ],
    ]);
  }

  if (!props.getProperty('SESSION_SIGNING_SECRET')) {
    props.setProperty('SESSION_SIGNING_SECRET', generateRandomSecret_());
  }
  if (!props.getProperty('CLINIC_TIMEZONE')) {
    props.setProperty('CLINIC_TIMEZONE', 'Asia/Kolkata');
  }
  if (!props.getProperty('QUEUE_VERSION')) {
    props.setProperty('QUEUE_VERSION', '1');
  }
  if (!props.getProperty('LAST_UPDATED')) {
    props.setProperty('LAST_UPDATED', String(Date.now()));
  }
  if (!props.getProperty('LAST_QUEUE_DATE')) {
    props.setProperty('LAST_QUEUE_DATE', getTodayDate_());
  }

  var generated = {};
  if (staffPasscodeOverride || !props.getProperty('STAFF_PASSCODE_HASH')) {
    var staffCode = staffPasscodeOverride || generateReadableCode_(10);
    props.setProperty('STAFF_PASSCODE_HASH', hashSecret_(staffCode));
    if (!staffPasscodeOverride) {
      generated.staffPasscode = staffCode;
    }
  }
  if (tvPasscodeOverride || !props.getProperty('TV_ACCESS_CODE_HASH')) {
    var tvCode = tvPasscodeOverride || generateReadableCode_(8);
    props.setProperty('TV_ACCESS_CODE_HASH', hashSecret_(tvCode));
    if (!tvPasscodeOverride) {
      generated.tvPasscode = tvCode;
    }
  }

  if (generated.staffPasscode || generated.tvPasscode) {
    Logger.log(
      'Generated initial passcodes (save securely, not shown again): ' +
        JSON.stringify(generated)
    );
  }
  Logger.log('VasudevQueue database setup complete for spreadsheet: ' + ss.getId());
  return {
    status: 'ok',
    spreadsheetId: ss.getId(),
    generatedPasscodes: generated,
  };
}

/**
 * Helper to update staff and/or TV passcodes from the Apps Script Editor.
 */
function setClinicPasscodes(staffPasscode, tvPasscode) {
  var props = PropertiesService.getScriptProperties();
  if (staffPasscode) {
    if (String(staffPasscode).trim().length < 6) {
      throw new Error('Staff passcode must be at least 6 characters.');
    }
    props.setProperty('STAFF_PASSCODE_HASH', hashSecret_(String(staffPasscode).trim()));
  }
  if (tvPasscode) {
    if (String(tvPasscode).trim().length < 4) {
      throw new Error('TV access code must be at least 4 characters.');
    }
    props.setProperty('TV_ACCESS_CODE_HASH', hashSecret_(String(tvPasscode).trim()));
  }
  props.setProperty('AUTH_EPOCH', String(Date.now()));
  return { status: 'ok', message: 'Passcodes updated and prior sessions invalidated.' };
}

function doGet(e) {
  try {
    var params = (e && e.parameter) || {};
    var action = String(params.action || '').trim();

    if (!action) {
      return jsonResponse_({
        status: 'error',
        code: 400,
        error: 'MISSING_ACTION',
        message: 'Action parameter is required.',
      });
    }

    // Reject any attempt to send patient names in URL query parameters
    if (params.patient_name !== undefined || params.name !== undefined) {
      return jsonResponse_({
        status: 'error',
        code: 400,
        error: 'INVALID_QUERY_PARAM',
        message: 'Patient details must never be sent in URL parameters.',
      });
    }

    if (action === 'health') {
      return jsonResponse_({
        status: 'ok',
        code: 200,
        action: 'health',
        auth_required: true,
        server_time: Date.now(),
        message: 'VasudevQueue API is online.',
      });
    }

    var session = requireSession_(params.token, null);
    if (!session.ok) {
      return jsonResponse_(session.errorResponse);
    }

    if (action === 'getQueue') {
      return jsonResponse_(handleGetQueue_(params));
    }
    if (action === 'getDoctors') {
      return jsonResponse_(handleGetDoctors_());
    }
    if (action === 'getStatistics') {
      return jsonResponse_(handleGetStatistics_(params));
    }

    return jsonResponse_({
      status: 'error',
      code: 400,
      error: 'UNKNOWN_ACTION',
      message: 'Unsupported GET action: ' + action,
    });
  } catch (err) {
    return errorResponseFromException_(err);
  }
}

function doPost(e) {
  try {
    var body = parsePostBody_(e);
    if (!body.ok) {
      return jsonResponse_(body.errorResponse);
    }
    var payload = body.data;
    var action = String(payload.action || '').trim();

    if (!action) {
      return jsonResponse_({
        status: 'error',
        code: 400,
        error: 'MISSING_ACTION',
        message: 'Action is required.',
      });
    }

    // Public authentication endpoints (validated by passcode or single-use pairing code)
    if (action === 'login') {
      return jsonResponse_(handleLogin_(payload));
    }
    if (action === 'pairTv') {
      return jsonResponse_(handlePairTv_(payload));
    }

    var session = requireSession_(payload.token, null);
    if (!session.ok) {
      return jsonResponse_(session.errorResponse);
    }

    if (action === 'verifySession') {
      return jsonResponse_({
        status: 'ok',
        code: 200,
        action: 'verifySession',
        role: session.claims.role,
        expires_at: session.claims.exp * 1000,
        server_time: Date.now(),
      });
    }

    if (action === 'logout') {
      revokeToken_(session.claims);
      return jsonResponse_({
        status: 'ok',
        code: 200,
        action: 'logout',
        message: 'Signed out successfully.',
      });
    }

    // Read actions also supported via authenticated POST
    if (action === 'getQueue') {
      return jsonResponse_(handleGetQueue_(payload));
    }
    if (action === 'getDoctors') {
      return jsonResponse_(handleGetDoctors_());
    }
    if (action === 'getStatistics') {
      return jsonResponse_(handleGetStatistics_(payload));
    }

    // All mutation actions strictly require receptionist ("staff") role
    if (session.claims.role !== 'staff') {
      return jsonResponse_({
        status: 'error',
        code: 403,
        error: 'FORBIDDEN_READ_ONLY',
        message: 'TV display sessions are strictly read-only.',
      });
    }

    if (action === 'createTvPairCode') {
      return jsonResponse_(handleCreateTvPairCode_());
    }

    // Critical queue mutations run inside LockService
    var writeActions = {
      addPatient: handleAddPatient_,
      updatePatient: handleUpdatePatient_,
      callNext: handleCallNext_,
      recallPatient: handleRecallPatient_,
      removePatient: handleRemovePatient_,
      resetQueue: handleResetQueue_,
    };

    var handler = writeActions[action];
    if (!handler) {
      return jsonResponse_({
        status: 'error',
        code: 400,
        error: 'UNKNOWN_ACTION',
        message: 'Unsupported POST action: ' + action,
      });
    }

    return jsonResponse_(runLockedWrite_(action, payload, handler));
  } catch (err) {
    return errorResponseFromException_(err);
  }
}

/* ==================== READ HANDLERS ==================== */

function handleGetDoctors_() {
  var ss = getSpreadsheet_();
  var doctors = readDoctors_(ss);
  var versionInfo = getVersionInfo_();
  return {
    status: 'ok',
    code: 200,
    action: 'getDoctors',
    doctors: doctors,
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: Date.now(),
  };
}

function handleGetQueue_(params) {
  var queueDate = normalizeDate_(params.queue_date) || getTodayDate_();
  var sinceVersion = params.since !== undefined && params.since !== '' ? Number(params.since) : null;
  var forceFull = String(params.full || '') === '1' || params.full === true;
  var versionInfo = getVersionInfo_();
  var now = Date.now();

  if (
    !forceFull &&
    sinceVersion !== null &&
    !isNaN(sinceVersion) &&
    sinceVersion === versionInfo.version &&
    versionInfo.lastDate === queueDate
  ) {
    return {
      status: 'ok',
      code: 200,
      action: 'getQueue',
      unchanged: true,
      version: versionInfo.version,
      last_updated: versionInfo.lastUpdated,
      server_time: now,
      queue_date: queueDate,
    };
  }

  var ss = getSpreadsheet_();
  var doctors = readDoctors_(ss);
  var settings = readSettings_(ss);
  var startedMap = readStartedAtMap_(ss, queueDate);
  var patients = readPatientsForDate_(ss, queueDate, startedMap);
  var statistics = computeStatistics_(patients, doctors, queueDate, now);

  return {
    status: 'ok',
    code: 200,
    action: 'getQueue',
    unchanged: false,
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: now,
    queue_date: queueDate,
    doctors: doctors,
    patients: patients,
    settings: settings,
    statistics: statistics,
  };
}

function handleGetStatistics_(params) {
  var queueDate = normalizeDate_(params.queue_date) || getTodayDate_();
  var ss = getSpreadsheet_();
  var doctors = readDoctors_(ss);
  var startedMap = readStartedAtMap_(ss, queueDate);
  var patients = readPatientsForDate_(ss, queueDate, startedMap);
  var now = Date.now();
  var statistics = computeStatistics_(patients, doctors, queueDate, now);
  var versionInfo = getVersionInfo_();

  return {
    status: 'ok',
    code: 200,
    action: 'getStatistics',
    queue_date: queueDate,
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: now,
    statistics: statistics,
  };
}

/* ==================== WRITE HANDLERS (LOCKED) ==================== */

function runLockedWrite_(action, payload, handler) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_TIMEOUT_MS);
  } catch (lockErr) {
    return {
      status: 'error',
      code: 503,
      error: 'LOCK_TIMEOUT',
      message: 'Queue is busy, please try again.',
    };
  }

  try {
    var reqId = normalizeRequestId_(payload.client_request_id);
    if (reqId) {
      var cached = getIdempotentResult_(action, reqId);
      if (cached) {
        cached.duplicate = true;
        return cached;
      }
    }

    var ss = getSpreadsheet_();
    var result = handler(ss, payload);
    if (result.status === 'ok' && reqId) {
      saveIdempotentResult_(action, reqId, result);
    }
    return result;
  } finally {
    lock.releaseLock();
  }
}

function handleAddPatient_(ss, payload) {
  var nameCheck = validatePatientName_(payload.patient_name);
  if (!nameCheck.ok) {
    return nameCheck.errorResponse;
  }
  var doctorId = normalizeDoctorId_(payload.doctor_id);
  var doctors = readDoctors_(ss);
  var doctor = findActiveDoctor_(doctors, doctorId);
  if (!doctor) {
    return {
      status: 'error',
      code: 400,
      error: 'INVALID_DOCTOR',
      message: 'Selected doctor is not active or does not exist.',
    };
  }

  var today = getTodayDate_();
  var now = Date.now();
  var patientsSheet = ss.getSheetByName(SHEET_NAMES.PATIENTS);
  var allRows = readAllPatientRows_(patientsSheet);

  // Sequential token per doctor_id and queue_date
  var maxToken = 0;
  for (var i = 0; i < allRows.length; i++) {
    var row = allRows[i];
    if (row.queue_date === today && row.doctor_id === doctorId) {
      if (row.token_number > maxToken) {
        maxToken = row.token_number;
      }
    }
  }
  var nextToken = maxToken + 1;
  var patientId = generateId_('pat');

  var newRow = [
    patientId,
    nameCheck.value,
    nextToken,
    doctorId,
    today,
    'waiting',
    now,
    '',
    '',
  ];
  appendPatientRow_(patientsSheet, newRow);
  appendQueueEvent_(ss, patientId, doctorId, 'REGISTERED', now);
  SpreadsheetApp.flush();

  var versionInfo = bumpVersion_(today, now);
  var patient = {
    patient_id: patientId,
    patient_name: nameCheck.value,
    token_number: nextToken,
    doctor_id: doctorId,
    queue_date: today,
    status: 'waiting',
    added_at: now,
    called_at: null,
    started_at: null,
    completed_at: null,
  };

  return {
    status: 'ok',
    code: 200,
    action: 'addPatient',
    message: 'Patient added with token ' + nextToken + '.',
    patient: patient,
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: now,
    queue_date: today,
  };
}

function handleUpdatePatient_(ss, payload) {
  var patientId = String(payload.patient_id || '').trim();
  if (!patientId) {
    return {
      status: 'error',
      code: 400,
      error: 'MISSING_PATIENT_ID',
      message: 'patient_id is required.',
    };
  }

  var today = getTodayDate_();
  var now = Date.now();
  var patientsSheet = ss.getSheetByName(SHEET_NAMES.PATIENTS);
  var rows = readAllPatientRows_(patientsSheet);
  var target = findPatientRow_(rows, patientId, today);

  if (!target) {
    return {
      status: 'error',
      code: 404,
      error: 'PATIENT_NOT_FOUND',
      message: 'Patient not found for today.',
    };
  }

  var updatedName = target.patient_name;
  if (payload.patient_name !== undefined) {
    var nameCheck = validatePatientName_(payload.patient_name);
    if (!nameCheck.ok) {
      return nameCheck.errorResponse;
    }
    updatedName = nameCheck.value;
  }

  var updatedDoctorId = target.doctor_id;
  var updatedToken = target.token_number;
  if (payload.doctor_id !== undefined) {
    var newDocId = normalizeDoctorId_(payload.doctor_id);
    if (newDocId !== target.doctor_id) {
      var doctors = readDoctors_(ss);
      if (!findActiveDoctor_(doctors, newDocId)) {
        return {
          status: 'error',
          code: 400,
          error: 'INVALID_DOCTOR',
          message: 'Target doctor is invalid or inactive.',
        };
      }
      if (target.status !== 'waiting') {
        return {
          status: 'error',
          code: 409,
          error: 'DOCTOR_CHANGE_NOT_ALLOWED',
          message: 'Only waiting patients can be transferred to another doctor.',
        };
      }
      updatedDoctorId = newDocId;
      var maxDocToken = 0;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].queue_date === today && rows[i].doctor_id === updatedDoctorId) {
          if (rows[i].token_number > maxDocToken) {
            maxDocToken = rows[i].token_number;
          }
        }
      }
      updatedToken = maxDocToken + 1;
    }
  }

  var updatedStatus = target.status;
  var updatedCalledAt = target.called_at;
  var updatedCompletedAt = target.completed_at;
  if (payload.status !== undefined) {
    var requestedStatus = String(payload.status).trim();
    if (!VALID_STATUSES[requestedStatus]) {
      return {
        status: 'error',
        code: 400,
        error: 'INVALID_STATUS',
        message: 'Unsupported patient status.',
      };
    }
    updatedStatus = requestedStatus;
    if (requestedStatus === 'with') {
      // Ensure at most one patient is "with" this doctor at a time
      for (var k = 0; k < rows.length; k++) {
        var other = rows[k];
        if (
          other.patient_id !== target.patient_id &&
          other.queue_date === today &&
          other.doctor_id === updatedDoctorId &&
          other.status === 'with'
        ) {
          writePatientRow_(patientsSheet, other.rowIndex, [
            other.patient_id,
            other.patient_name,
            other.token_number,
            other.doctor_id,
            other.queue_date,
            'done',
            other.added_at,
            other.called_at || '',
            now,
          ]);
          appendQueueEvent_(ss, other.patient_id, updatedDoctorId, 'COMPLETED', now);
        }
      }
      updatedCalledAt = updatedCalledAt || now;
      updatedCompletedAt = null;
    } else if (requestedStatus === 'done' || requestedStatus === 'removed') {
      updatedCompletedAt = now;
    } else if (requestedStatus === 'waiting') {
      updatedCalledAt = null;
      updatedCompletedAt = null;
    }
  }

  writePatientRow_(patientsSheet, target.rowIndex, [
    target.patient_id,
    updatedName,
    updatedToken,
    updatedDoctorId,
    target.queue_date,
    updatedStatus,
    target.added_at,
    updatedCalledAt || '',
    updatedCompletedAt || '',
  ]);
  appendQueueEvent_(ss, target.patient_id, updatedDoctorId, 'UPDATED', now);
  SpreadsheetApp.flush();

  var versionInfo = bumpVersion_(today, now);
  return {
    status: 'ok',
    code: 200,
    action: 'updatePatient',
    message: 'Patient updated.',
    patient: {
      patient_id: target.patient_id,
      patient_name: updatedName,
      token_number: updatedToken,
      doctor_id: updatedDoctorId,
      queue_date: target.queue_date,
      status: updatedStatus,
      added_at: target.added_at,
      called_at: updatedCalledAt,
      completed_at: updatedCompletedAt,
    },
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: now,
    queue_date: today,
  };
}

function handleCallNext_(ss, payload) {
  var doctorId = normalizeDoctorId_(payload.doctor_id);
  var doctors = readDoctors_(ss);
  if (!findActiveDoctor_(doctors, doctorId)) {
    return {
      status: 'error',
      code: 400,
      error: 'INVALID_DOCTOR',
      message: 'Doctor not found or inactive.',
    };
  }

  var today = getTodayDate_();
  var now = Date.now();
  var patientsSheet = ss.getSheetByName(SHEET_NAMES.PATIENTS);
  var rows = readAllPatientRows_(patientsSheet);

  // Determine current active patient for concurrency check
  var currentWith = null;
  for (var c = 0; c < rows.length; c++) {
    if (
      rows[c].queue_date === today &&
      rows[c].doctor_id === doctorId &&
      rows[c].status === 'with'
    ) {
      currentWith = rows[c];
      break;
    }
  }

  if (payload.expected_current_id !== undefined) {
    var expectedCurrentId = payload.expected_current_id ? String(payload.expected_current_id).trim() : '';
    var actualCurrentId = currentWith ? currentWith.patient_id : '';
    if (expectedCurrentId !== actualCurrentId) {
      return {
        status: 'error',
        code: 409,
        error: 'QUEUE_STATE_CHANGED',
        message: 'Queue was already updated by another receptionist. Latest queue loaded.',
      };
    }
  }

  var requestedPatientId = payload.patient_id ? String(payload.patient_id).trim() : '';
  var nextPatient = null;

  if (requestedPatientId) {
    nextPatient = findPatientRow_(rows, requestedPatientId, today);
    if (!nextPatient || nextPatient.doctor_id !== doctorId) {
      return {
        status: 'error',
        code: 404,
        error: 'PATIENT_NOT_FOUND',
        message: 'Requested waiting patient was not found for this doctor.',
      };
    }
    if (nextPatient.status !== 'waiting') {
      return {
        status: 'error',
        code: 409,
        error: 'ALREADY_CALLED',
        message: 'Patient has already been called or removed by another user.',
      };
    }
  } else {
    // Pick earliest token among waiting patients for this doctor today
    for (var i = 0; i < rows.length; i++) {
      var candidate = rows[i];
      if (
        candidate.queue_date === today &&
        candidate.doctor_id === doctorId &&
        candidate.status === 'waiting'
      ) {
        if (!nextPatient || candidate.token_number < nextPatient.token_number) {
          nextPatient = candidate;
        }
      }
    }
  }

  if (payload.expected_next_id !== undefined) {
    var expectedNextId = payload.expected_next_id ? String(payload.expected_next_id).trim() : '';
    var actualNextId = nextPatient ? nextPatient.patient_id : '';
    if (expectedNextId !== actualNextId) {
      return {
        status: 'error',
        code: 409,
        error: 'QUEUE_STATE_CHANGED',
        message: 'Next waiting patient changed due to a concurrent update.',
      };
    }
  }

  // Complete any patient currently "with" this doctor
  var completedCount = 0;
  for (var j = 0; j < rows.length; j++) {
    var active = rows[j];
    if (
      active.queue_date === today &&
      active.doctor_id === doctorId &&
      active.status === 'with'
    ) {
      writePatientRow_(patientsSheet, active.rowIndex, [
        active.patient_id,
        active.patient_name,
        active.token_number,
        active.doctor_id,
        active.queue_date,
        'done',
        active.added_at,
        active.called_at || '',
        now,
      ]);
      appendQueueEvent_(ss, active.patient_id, doctorId, 'COMPLETED', now);
      completedCount++;
    }
  }

  if (!nextPatient && completedCount === 0) {
    return {
      status: 'error',
      code: 409,
      error: 'QUEUE_EMPTY',
      message: 'No waiting or active patient for this doctor.',
    };
  }

  var calledPatientDto = null;
  if (nextPatient) {
    writePatientRow_(patientsSheet, nextPatient.rowIndex, [
      nextPatient.patient_id,
      nextPatient.patient_name,
      nextPatient.token_number,
      nextPatient.doctor_id,
      nextPatient.queue_date,
      'with',
      nextPatient.added_at,
      now,
      '',
    ]);
    appendQueueEvent_(ss, nextPatient.patient_id, doctorId, 'CALLED', now);
    calledPatientDto = {
      patient_id: nextPatient.patient_id,
      patient_name: nextPatient.patient_name,
      token_number: nextPatient.token_number,
      doctor_id: nextPatient.doctor_id,
      queue_date: nextPatient.queue_date,
      status: 'with',
      added_at: nextPatient.added_at,
      called_at: now,
      started_at: now,
      completed_at: null,
    };
  }

  SpreadsheetApp.flush();
  var versionInfo = bumpVersion_(today, now);
  return {
    status: 'ok',
    code: 200,
    action: 'callNext',
    message: calledPatientDto
      ? 'Called token ' + calledPatientDto.token_number + '.'
      : 'Completed current consultation.',
    called_patient: calledPatientDto,
    completed_count: completedCount,
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: now,
    queue_date: today,
  };
}

function handleRecallPatient_(ss, payload) {
  var doctorId = normalizeDoctorId_(payload.doctor_id);
  var today = getTodayDate_();
  var now = Date.now();
  var patientsSheet = ss.getSheetByName(SHEET_NAMES.PATIENTS);
  var rows = readAllPatientRows_(patientsSheet);

  var current = null;
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (
      row.queue_date === today &&
      row.doctor_id === doctorId &&
      row.status === 'with'
    ) {
      current = row;
      break;
    }
  }

  if (!current) {
    return {
      status: 'error',
      code: 409,
      error: 'NO_ACTIVE_PATIENT',
      message: 'No patient is currently with this doctor to recall.',
    };
  }

  if (payload.patient_id && String(payload.patient_id).trim() !== current.patient_id) {
    return {
      status: 'error',
      code: 409,
      error: 'ACTIVE_PATIENT_CHANGED',
      message: 'Current patient changed; queue refreshed.',
    };
  }

  writePatientRow_(patientsSheet, current.rowIndex, [
    current.patient_id,
    current.patient_name,
    current.token_number,
    current.doctor_id,
    current.queue_date,
    'with',
    current.added_at,
    now,
    '',
  ]);
  appendQueueEvent_(ss, current.patient_id, doctorId, 'RECALLED', now);
  SpreadsheetApp.flush();

  var versionInfo = bumpVersion_(today, now);
  return {
    status: 'ok',
    code: 200,
    action: 'recallPatient',
    message: 'Recalled token ' + current.token_number + '.',
    patient: {
      patient_id: current.patient_id,
      patient_name: current.patient_name,
      token_number: current.token_number,
      doctor_id: current.doctor_id,
      queue_date: current.queue_date,
      status: 'with',
      added_at: current.added_at,
      called_at: now,
      completed_at: null,
    },
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: now,
    queue_date: today,
  };
}

function handleRemovePatient_(ss, payload) {
  var patientId = String(payload.patient_id || '').trim();
  if (!patientId) {
    return {
      status: 'error',
      code: 400,
      error: 'MISSING_PATIENT_ID',
      message: 'patient_id is required.',
    };
  }

  var today = getTodayDate_();
  var now = Date.now();
  var patientsSheet = ss.getSheetByName(SHEET_NAMES.PATIENTS);
  var rows = readAllPatientRows_(patientsSheet);
  var target = findPatientRow_(rows, patientId, today);

  if (!target) {
    return {
      status: 'error',
      code: 404,
      error: 'PATIENT_NOT_FOUND',
      message: 'Patient not found for today.',
    };
  }
  if (target.status === 'done' || target.status === 'removed') {
    return {
      status: 'error',
      code: 409,
      error: 'ALREADY_FINALIZED',
      message: 'Patient was already completed or removed.',
    };
  }

  writePatientRow_(patientsSheet, target.rowIndex, [
    target.patient_id,
    target.patient_name,
    target.token_number,
    target.doctor_id,
    target.queue_date,
    'removed',
    target.added_at,
    target.called_at || '',
    now,
  ]);
  appendQueueEvent_(ss, target.patient_id, target.doctor_id, 'REMOVED', now);
  SpreadsheetApp.flush();

  var versionInfo = bumpVersion_(today, now);
  return {
    status: 'ok',
    code: 200,
    action: 'removePatient',
    message: 'Patient removed from queue.',
    patient_id: target.patient_id,
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: now,
    queue_date: today,
  };
}

function handleResetQueue_(ss, payload) {
  var today = getTodayDate_();
  var now = Date.now();
  var doctorFilter = payload.doctor_id ? normalizeDoctorId_(payload.doctor_id) : '';
  var mode = payload.mode === 'reset_all_today' ? 'reset_all_today' : 'clear_active';
  var patientsSheet = ss.getSheetByName(SHEET_NAMES.PATIENTS);
  var rows = readAllPatientRows_(patientsSheet);
  var affected = 0;

  if (mode === 'reset_all_today') {
    // Delete rows bottom-to-top for today (or specified doctor) so token numbers restart at 1
    for (var i = rows.length - 1; i >= 0; i--) {
      var r = rows[i];
      if (r.queue_date === today && (!doctorFilter || r.doctor_id === doctorFilter)) {
        patientsSheet.deleteRow(r.rowIndex);
        affected++;
      }
    }
    appendQueueEvent_(ss, 'SYSTEM', doctorFilter || 'ALL', 'QUEUE_RESET_FULL', now);
  } else {
    for (var j = 0; j < rows.length; j++) {
      var active = rows[j];
      if (
        active.queue_date === today &&
        (!doctorFilter || active.doctor_id === doctorFilter) &&
        (active.status === 'waiting' || active.status === 'with')
      ) {
        writePatientRow_(patientsSheet, active.rowIndex, [
          active.patient_id,
          active.patient_name,
          active.token_number,
          active.doctor_id,
          active.queue_date,
          'removed',
          active.added_at,
          active.called_at || '',
          now,
        ]);
        affected++;
      }
    }
    appendQueueEvent_(ss, 'SYSTEM', doctorFilter || 'ALL', 'QUEUE_RESET', now);
  }

  SpreadsheetApp.flush();
  var versionInfo = bumpVersion_(today, now);
  return {
    status: 'ok',
    code: 200,
    action: 'resetQueue',
    mode: mode,
    affected_count: affected,
    message: 'Queue reset completed (' + affected + ' records updated).',
    version: versionInfo.version,
    last_updated: versionInfo.lastUpdated,
    server_time: now,
    queue_date: today,
  };
}

/* ==================== AUTHENTICATION & SESSIONS ==================== */

function handleLogin_(payload) {
  var requestedRole = payload.role === 'tv' ? 'tv' : 'staff';
  var passcode = String(payload.passcode || '').trim();
  if (!passcode || passcode.length > 128) {
    return {
      status: 'error',
      code: 400,
      error: 'INVALID_CREDENTIALS',
      message: 'Passcode is required.',
    };
  }

  var cache = CacheService.getScriptCache();
  var failKey = 'AUTH_FAIL:' + requestedRole;
  var failCount = Number(cache.get(failKey) || '0');
  if (failCount >= MAX_LOGIN_FAILURES) {
    return {
      status: 'error',
      code: 429,
      error: 'TOO_MANY_ATTEMPTS',
      message: 'Too many failed login attempts. Please wait 5 minutes.',
    };
  }

  var props = PropertiesService.getScriptProperties();
  var storedHash =
    requestedRole === 'tv'
      ? props.getProperty('TV_ACCESS_CODE_HASH')
      : props.getProperty('STAFF_PASSCODE_HASH');

  if (!storedHash) {
    return {
      status: 'error',
      code: 500,
      error: 'AUTH_NOT_CONFIGURED',
      message: 'Server passcodes are not configured. Run setupDatabase() in Apps Script.',
    };
  }

  if (!verifySecretHash_(passcode, storedHash)) {
    cache.put(failKey, String(failCount + 1), LOGIN_WINDOW_SEC);
    return {
      status: 'error',
      code: 401,
      error: 'INVALID_PASSCODE',
      message: 'Incorrect passcode.',
    };
  }

  cache.remove(failKey);
  var session = issueSessionToken_(requestedRole);
  return {
    status: 'ok',
    code: 200,
    action: 'login',
    session: session,
  };
}

function handleCreateTvPairCode_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_TIMEOUT_MS);
  try {
    var code = generateReadableCode_(6);
    var cache = CacheService.getScriptCache();
    cache.put('TV_PAIR:' + code, JSON.stringify({ createdAt: Date.now() }), TV_PAIR_TTL_SEC);
    return {
      status: 'ok',
      code: 200,
      action: 'createTvPairCode',
      pair_code: code,
      expires_in_seconds: TV_PAIR_TTL_SEC,
      expires_at: Date.now() + TV_PAIR_TTL_SEC * 1000,
    };
  } finally {
    lock.releaseLock();
  }
}

function handlePairTv_(payload) {
  var code = String(payload.pair_code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  if (code.length < 4 || code.length > 12) {
    return {
      status: 'error',
      code: 400,
      error: 'INVALID_PAIR_CODE',
      message: 'Valid TV pairing code is required.',
    };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_TIMEOUT_MS);
  try {
    var cache = CacheService.getScriptCache();
    var key = 'TV_PAIR:' + code;
    var record = cache.get(key);
    if (!record) {
      return {
        status: 'error',
        code: 401,
        error: 'PAIR_CODE_EXPIRED',
        message: 'Pairing code is invalid or expired.',
      };
    }
    cache.remove(key);
    var session = issueSessionToken_('tv');
    return {
      status: 'ok',
      code: 200,
      action: 'pairTv',
      session: session,
    };
  } finally {
    lock.releaseLock();
  }
}

function issueSessionToken_(role) {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('SESSION_SIGNING_SECRET');
  if (!secret) {
    secret = generateRandomSecret_();
    props.setProperty('SESSION_SIGNING_SECRET', secret);
  }
  var nowSec = Math.floor(Date.now() / 1000);
  var ttl = role === 'tv' ? TV_SESSION_TTL_SEC : STAFF_SESSION_TTL_SEC;
  var epoch = props.getProperty('AUTH_EPOCH') || '0';
  var claims = {
    role: role,
    iat: nowSec,
    exp: nowSec + ttl,
    epoch: epoch,
    jti: generateId_('tok'),
  };
  var payloadB64 = base64UrlEncode_(JSON.stringify(claims));
  var sigBytes = Utilities.computeHmacSha256Signature(payloadB64, secret);
  var sigB64 = base64UrlEncodeBytes_(sigBytes);
  return {
    token: payloadB64 + '.' + sigB64,
    role: role,
    expires_at: claims.exp * 1000,
  };
}

function requireSession_(token, requiredRole) {
  if (!token || typeof token !== 'string') {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 401,
        error: 'UNAUTHORIZED',
        message: 'Authorization token is required.',
      },
    };
  }

  var parts = token.split('.');
  if (parts.length !== 2) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 401,
        error: 'INVALID_TOKEN',
        message: 'Malformed authorization token.',
      },
    };
  }

  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('SESSION_SIGNING_SECRET');
  if (!secret) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 401,
        error: 'AUTH_NOT_CONFIGURED',
        message: 'Server signing secret is not initialized.',
      },
    };
  }

  var expectedSig = base64UrlEncodeBytes_(
    Utilities.computeHmacSha256Signature(parts[0], secret)
  );
  if (!constantTimeEquals_(parts[1], expectedSig)) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 401,
        error: 'INVALID_SIGNATURE',
        message: 'Invalid authorization token.',
      },
    };
  }

  var claims;
  try {
    claims = JSON.parse(base64UrlDecode_(parts[0]));
  } catch (e) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 401,
        error: 'INVALID_TOKEN',
        message: 'Corrupted authorization token.',
      },
    };
  }

  var nowSec = Math.floor(Date.now() / 1000);
  if (!claims.exp || nowSec >= claims.exp) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 401,
        error: 'TOKEN_EXPIRED',
        message: 'Session expired. Please sign in again.',
      },
    };
  }

  var currentEpoch = props.getProperty('AUTH_EPOCH') || '0';
  if ((claims.epoch || '0') !== currentEpoch) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 401,
        error: 'SESSION_REVOKED',
        message: 'Session was revoked. Please sign in again.',
      },
    };
  }

  if (CacheService.getScriptCache().get('REVOKED:' + claims.jti)) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 401,
        error: 'SESSION_REVOKED',
        message: 'Session signed out.',
      },
    };
  }

  if (requiredRole && claims.role !== requiredRole) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 403,
        error: 'FORBIDDEN',
        message: 'Insufficient role permissions.',
      },
    };
  }

  return { ok: true, claims: claims };
}

function revokeToken_(claims) {
  if (!claims || !claims.jti) return;
  var ttl = Math.max(60, Math.min(21600, (claims.exp || 0) - Math.floor(Date.now() / 1000)));
  CacheService.getScriptCache().put('REVOKED:' + claims.jti, '1', ttl);
}

/* ==================== SPREADSHEET ACCESS HELPERS ==================== */

function getSpreadsheet_(overrideId) {
  var id = overrideId || PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (id) {
    return SpreadsheetApp.openById(id);
  }
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('SPREADSHEET_ID is not set in Script Properties.');
  }
  return active;
}

function ensureSheetWithHeaders_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readDoctors_(ss) {
  var sheet = ss.getSheetByName(SHEET_NAMES.DOCTORS);
  if (!sheet || sheet.getLastRow() < 2) {
    return [];
  }
  var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var id = normalizeDoctorId_(row[0]);
    var name = String(row[1] || '').trim();
    var active = row[2] === true || String(row[2]).toUpperCase() === 'TRUE' || row[2] === 1;
    if (id && name && active) {
      out.push({
        doctor_id: id,
        doctor_name: name,
        is_active: true,
      });
    }
  }
  return out;
}

function readSettings_(ss) {
  var sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  var defaults = {
    hospital_name: 'Vasudev Multispeciality Hospital & Research Centre, Raipur',
    ambulance_number: '79870 25114',
    helpdesk_number: '90390 33712',
    language: 'hi-Latn',
  };
  if (!sheet || sheet.getLastRow() < 2) {
    return defaults;
  }
  var row = sheet.getRange(2, 1, 1, 4).getValues()[0];
  return {
    hospital_name: String(row[0] || defaults.hospital_name).trim(),
    ambulance_number: String(row[1] || defaults.ambulance_number).trim(),
    helpdesk_number: String(row[2] || defaults.helpdesk_number).trim(),
    language: String(row[3] || defaults.language).trim(),
  };
}

function readAllPatientRows_(sheet) {
  if (!sheet || sheet.getLastRow() < 2) {
    return [];
  }
  var numRows = sheet.getLastRow() - 1;
  var values = sheet.getRange(2, 1, numRows, 9).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var pid = String(r[0] || '').trim();
    if (!pid) continue;
    out.push({
      rowIndex: i + 2,
      patient_id: pid,
      patient_name: String(r[1] || ''),
      token_number: Number(r[2]) || 0,
      doctor_id: normalizeDoctorId_(r[3]),
      queue_date: normalizeDateValue_(r[4]),
      status: String(r[5] || 'waiting').trim(),
      added_at: Number(r[6]) || 0,
      called_at: r[7] ? Number(r[7]) : null,
      completed_at: r[8] ? Number(r[8]) : null,
    });
  }
  return out;
}

function readStartedAtMap_(ss, queueDate) {
  var sheet = ss.getSheetByName(SHEET_NAMES.EVENTS);
  var map = {};
  if (!sheet || sheet.getLastRow() < 2) {
    return map;
  }
  var numRows = sheet.getLastRow() - 1;
  var values = sheet.getRange(2, 1, numRows, 5).getValues();
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (String(r[3]) === 'CALLED') {
      var pid = String(r[1] || '').trim();
      var ts = Number(r[4]) || 0;
      if (pid && ts && (!map[pid] || ts < map[pid])) {
        map[pid] = ts;
      }
    }
  }
  return map;
}

function readPatientsForDate_(ss, queueDate, startedMap) {
  var sheet = ss.getSheetByName(SHEET_NAMES.PATIENTS);
  var allRows = readAllPatientRows_(sheet);
  var out = [];
  for (var i = 0; i < allRows.length; i++) {
    var r = allRows[i];
    if (r.queue_date === queueDate) {
      out.push({
        patient_id: r.patient_id,
        patient_name: r.patient_name,
        token_number: r.token_number,
        doctor_id: r.doctor_id,
        queue_date: r.queue_date,
        status: r.status,
        added_at: r.added_at,
        called_at: r.called_at,
        started_at: startedMap[r.patient_id] || r.called_at,
        completed_at: r.completed_at,
      });
    }
  }
  out.sort(function (a, b) {
    if (a.token_number !== b.token_number) {
      return a.token_number - b.token_number;
    }
    return a.added_at - b.added_at;
  });
  return out;
}

function appendPatientRow_(sheet, rowValues) {
  var nextRow = sheet.getLastRow() + 1;
  var range = sheet.getRange(nextRow, 1, 1, 9);
  range.setNumberFormats([['@', '@', '0', '@', '@', '@', '0', '0', '0']]);
  range.setValues([rowValues]);
}

function writePatientRow_(sheet, rowIndex, rowValues) {
  var range = sheet.getRange(rowIndex, 1, 1, 9);
  range.setNumberFormats([['@', '@', '0', '@', '@', '@', '0', '0', '0']]);
  range.setValues([rowValues]);
}

function appendQueueEvent_(ss, patientId, doctorId, eventType, ts) {
  var sheet = ss.getSheetByName(SHEET_NAMES.EVENTS);
  var nextRow = sheet.getLastRow() + 1;
  var range = sheet.getRange(nextRow, 1, 1, 5);
  range.setNumberFormats([['@', '@', '@', '@', '0']]);
  range.setValues([[generateId_('evt'), patientId, doctorId, eventType, ts]]);
}

/* ==================== VALIDATION & STATISTICS ==================== */

function validatePatientName_(raw) {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 400,
        error: 'INVALID_NAME',
        message: 'Patient name must be text.',
      },
    };
  }
  var clean = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!clean) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 400,
        error: 'EMPTY_NAME',
        message: 'Patient name is required.',
      },
    };
  }
  if (clean.length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 400,
        error: 'NAME_TOO_LONG',
        message: 'Patient name cannot exceed ' + MAX_NAME_LENGTH + ' characters.',
      },
    };
  }
  if (/^[=+\-@]/.test(clean)) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 400,
        error: 'INVALID_CHARACTER',
        message: 'Patient name cannot start with =, +, -, or @.',
      },
    };
  }
  return { ok: true, value: clean };
}

function computeStatistics_(patients, doctors, queueDate, now) {
  var waitingCount = 0;
  var withCount = 0;
  var doneCount = 0;
  var removedCount = 0;
  var waitSumMs = 0;
  var waitMeasured = 0;
  var maxWaitingMinutes = 0;

  var docMap = {};
  for (var d = 0; d < doctors.length; d++) {
    docMap[doctors[d].doctor_id] = {
      doctor_id: doctors[d].doctor_id,
      doctor_name: doctors[d].doctor_name,
      waiting_count: 0,
      with_count: 0,
      done_count: 0,
      removed_count: 0,
      total_registered: 0,
      latest_token: 0,
    };
  }

  for (var i = 0; i < patients.length; i++) {
    var p = patients[i];
    var docStats = docMap[p.doctor_id];
    if (docStats) {
      docStats.total_registered++;
      if (p.token_number > docStats.latest_token) {
        docStats.latest_token = p.token_number;
      }
    }

    if (p.status === 'waiting') {
      waitingCount++;
      if (docStats) docStats.waiting_count++;
      var curWaitMin = Math.max(0, Math.floor((now - p.added_at) / 60000));
      if (curWaitMin > maxWaitingMinutes) {
        maxWaitingMinutes = curWaitMin;
      }
    } else if (p.status === 'with') {
      withCount++;
      if (docStats) docStats.with_count++;
    } else if (p.status === 'done') {
      doneCount++;
      if (docStats) docStats.done_count++;
    } else if (p.status === 'removed') {
      removedCount++;
      if (docStats) docStats.removed_count++;
    }

    var firstCall = p.started_at || p.called_at;
    if (firstCall && p.added_at && firstCall >= p.added_at) {
      waitSumMs += firstCall - p.added_at;
      waitMeasured++;
    }
  }

  var perDoctor = [];
  for (var k = 0; k < doctors.length; k++) {
    perDoctor.push(docMap[doctors[k].doctor_id]);
  }

  return {
    queue_date: queueDate,
    total_registered: patients.length,
    waiting_count: waitingCount,
    in_consultation_count: withCount,
    completed_count: doneCount,
    removed_count: removedCount,
    avg_wait_minutes: waitMeasured > 0 ? Math.round(waitSumMs / waitMeasured / 60000) : 0,
    max_wait_minutes: maxWaitingMinutes,
    per_doctor: perDoctor,
  };
}

/* ==================== UTILITIES ==================== */

function parsePostBody_(e) {
  if (!e || !e.postData || !e.postData.contents) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 400,
        error: 'EMPTY_BODY',
        message: 'POST body is required.',
      },
    };
  }
  try {
    var parsed = JSON.parse(e.postData.contents);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Body must be a JSON object.');
    }
    return { ok: true, data: parsed };
  } catch (err) {
    return {
      ok: false,
      errorResponse: {
        status: 'error',
        code: 400,
        error: 'INVALID_JSON',
        message: 'Invalid JSON request payload.',
      },
    };
  }
}

function findActiveDoctor_(doctors, doctorId) {
  for (var i = 0; i < doctors.length; i++) {
    if (doctors[i].doctor_id === doctorId && doctors[i].is_active) {
      return doctors[i];
    }
  }
  return null;
}

function findPatientRow_(rows, patientId, queueDate) {
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].patient_id === patientId && rows[i].queue_date === queueDate) {
      return rows[i];
    }
  }
  return null;
}

function normalizeDoctorId_(val) {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function normalizeDate_(val) {
  if (!val) return '';
  var s = String(val).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function normalizeDateValue_(val) {
  if (val instanceof Date) {
    var tz = PropertiesService.getScriptProperties().getProperty('CLINIC_TIMEZONE') || 'Asia/Kolkata';
    return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
  }
  return String(val || '').trim();
}

function getTodayDate_() {
  var tz = PropertiesService.getScriptProperties().getProperty('CLINIC_TIMEZONE') || 'Asia/Kolkata';
  return Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
}

function getVersionInfo_() {
  var props = PropertiesService.getScriptProperties();
  return {
    version: Number(props.getProperty('QUEUE_VERSION') || '1'),
    lastUpdated: Number(props.getProperty('LAST_UPDATED') || String(Date.now())),
    lastDate: props.getProperty('LAST_QUEUE_DATE') || getTodayDate_(),
  };
}

function bumpVersion_(queueDate, now) {
  var props = PropertiesService.getScriptProperties();
  var nextVersion = Number(props.getProperty('QUEUE_VERSION') || '1') + 1;
  props.setProperties({
    QUEUE_VERSION: String(nextVersion),
    LAST_UPDATED: String(now),
    LAST_QUEUE_DATE: queueDate,
  });
  return { version: nextVersion, lastUpdated: now };
}

function normalizeRequestId_(raw) {
  if (typeof raw !== 'string') return '';
  var clean = raw.trim();
  if (!clean || clean.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(clean)) {
    return '';
  }
  return clean;
}

function getIdempotentResult_(action, reqId) {
  var raw = CacheService.getScriptCache().get('REQ:' + action + ':' + reqId);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function saveIdempotentResult_(action, reqId, result) {
  CacheService.getScriptCache().put(
    'REQ:' + action + ':' + reqId,
    JSON.stringify(result),
    21600
  );
}

function generateId_(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + Utilities.getUuid().slice(0, 8);
}

function generateRandomSecret_() {
  return (
    Utilities.getUuid().replace(/-/g, '') +
    Utilities.getUuid().replace(/-/g, '')
  );
}

function generateReadableCode_(length) {
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var out = '';
  for (var i = 0; i < length; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function hashSecret_(plain) {
  var salt = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    salt + ':' + plain,
    Utilities.Charset.UTF_8
  );
  return salt + ':' + base64UrlEncodeBytes_(digest);
}

function verifySecretHash_(plain, storedHash) {
  var parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  var salt = parts[0];
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    salt + ':' + plain,
    Utilities.Charset.UTF_8
  );
  return constantTimeEquals_(base64UrlEncodeBytes_(digest), parts[1]);
}

function constantTimeEquals_(a, b) {
  var s1 = String(a || '');
  var s2 = String(b || '');
  if (s1.length !== s2.length) return false;
  var diff = 0;
  for (var i = 0; i < s1.length; i++) {
    diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
  }
  return diff === 0;
}

function base64UrlEncode_(text) {
  return Utilities.base64EncodeWebSafe(text, Utilities.Charset.UTF_8).replace(/=+$/, '');
}

function base64UrlEncodeBytes_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function base64UrlDecode_(b64) {
  var padded = b64.replace(/-/g, '+').replace(/_/g, '/');
  while (padded.length % 4 !== 0) {
    padded += '=';
  }
  return Utilities.newBlob(Utilities.base64Decode(padded)).getDataAsString('UTF-8');
}

function errorResponseFromException_(err) {
  return jsonResponse_({
    status: 'error',
    code: 500,
    error: 'INTERNAL_ERROR',
    message: err && err.message ? err.message : 'Unexpected server error.',
  });
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
