# VasudevQueue – Architecture & Security Specification

## Overview

VasudevQueue is a hospital outpatient queue and waiting-room TV display application for **Vasudev Multispeciality Hospital & Research Centre, Raipur**.

```mermaid
flowchart LR
  R1["Receptionist Browser A<br/>(Vercel SPA · Role: staff)"] -->|"GET /exec?action=getQueue (every 2.5s)<br/>POST /exec (text/plain JSON)"| GAS["Google Apps Script Web App<br/>(Execute as: Me · LockService)"]
  R2["Receptionist Browser B<br/>(Vercel SPA · Role: staff)"] -->|"GET /exec / POST /exec"| GAS
  TV["HDMI / Wi-Fi TV Display<br/>(Vercel SPA /tv · Role: tv read-only)"] -->|"GET /exec?action=getQueue (every 2.5s)<br/>POST mutations rejected (403)"| GAS
  GAS -->|"Private SpreadsheetApp.openById()"| GS[("Private Google Spreadsheet<br/>Doctors · Patients · QueueEvents · Settings")]
```

## Architecture Choices

- **Frontend:** React 18 + TypeScript + Vite (`src/`), deployed as a static SPA on **Vercel**.
- **Backend API:** Google Apps Script Web App (`apps-script/Code.gs`), deployed with **Execute as: Me** so the spreadsheet stays completely private.
- **Database:** Private Google Sheets workbook with four sheets (`Doctors`, `Patients`, `QueueEvents`, `Settings`).
- **No Node.js server / No Firebase / No Supabase.**

## Google Sheets Schema

| Sheet | Columns | Purpose |
|---|---|---|
| `Doctors` | `doctor_id`, `doctor_name`, `is_active` | Active clinic doctors (`1: Dr Varun Agrawal`, `2: Dr Nayna Goyal`) |
| `Patients` | `patient_id`, `patient_name`, `token_number`, `doctor_id`, `queue_date`, `status`, `added_at`, `called_at`, `completed_at` | Daily patient queue rows (`waiting`, `with`, `done`, `removed`) |
| `QueueEvents` | `event_id`, `patient_id`, `doctor_id`, `event_type`, `event_timestamp` | Append-only audit log (`REGISTERED`, `CALLED`, `RECALLED`, `COMPLETED`, `REMOVED`, `UPDATED`, `QUEUE_RESET`, `QUEUE_RESET_FULL`) |
| `Settings` | `hospital_name`, `ambulance_number`, `helpdesk_number`, `language` | Hospital branding & contact details |

## Apps Script API Contract

- **`doGet(e)`**
  - `health`: Returns API readiness without exposing any patient or doctor rows.
  - `getQueue`: Requires valid session token (`staff` or `tv`). Supports `since=<version>` for lightweight `unchanged: true` responses and `full=1` for complete recovery snapshots.
  - `getDoctors`: Returns active doctors (`staff` or `tv`).
  - `getStatistics`: Returns daily overall and per-doctor queue metrics (`staff` or `tv`).
- **`doPost(e)`** (CORS-safe `Content-Type: text/plain;charset=utf-8` JSON payload)
  - Public auth actions: `login` (`staff` or `tv` passcode with rate limiting), `pairTv` (single-use 6-character pairing code).
  - Authenticated session actions: `verifySession`, `logout`, `getQueue`, `getDoctors`, `getStatistics`.
  - Staff-only locked write actions (`tv` role gets `403 FORBIDDEN_READ_ONLY`):
    - `createTvPairCode`: Issues 5-minute single-use TV pairing code.
    - `addPatient`: Server-side validation + formula-injection check + atomic per-doctor/day sequential token under `LockService`.
    - `updatePatient`: Updates waiting patient name or transfers waiting patient between active doctors.
    - `callNext`: Completes current `with` patient (if any) and promotes next waiting (or targeted `patient_id`) under `LockService` + optimistic `expected_current_id` / `expected_next_id` concurrency protection (`409 QUEUE_STATE_CHANGED` if another receptionist acted first).
    - `recallPatient`: Updates `called_at` on current `with` patient so TV displays re-announce without losing `started_at`.
    - `removePatient`: Marks waiting/active patient as `removed`.
    - `resetQueue`: `clear_active` (marks `waiting`/`with` as `removed`) or `reset_all_today` (clears today's `Patients` rows while keeping `QueueEvents`).

## Synchronization & Reliability

- `QueueSyncService` (`src/services/syncService.ts`) polls `getQueue` every `2500ms`.
- Sends `since=<version>`; when `unchanged: true`, skips React snapshot updates so the UI does not re-render unnecessarily.
- Rejects out-of-order stale `GET` responses using monotonic request sequence numbers, mutation epoch barriers, and server `version` comparisons.
- On network loss, switches to exponential backoff (`2.5s` → `4s` → `6.4s` → `10s`) and automatically requests `full=1` on reconnect or `online` browser events.
- `QueueSpeechService` (`src/services/speechService.ts`) deduplicates Hindi/English Web Speech announcements by `${patient_id}:${called_at}`.

## Security Guarantees

1. **Private Spreadsheet:** Never shared with "Anyone with link"; Apps Script runs as the owner (`USER_DEPLOYING`).
2. **No Frontend Secrets:** Only `VITE_GOOGLE_SCRIPT_URL` is configured in Vite/Vercel. Passcodes (`STAFF_PASSCODE_HASH`, `TV_ACCESS_CODE_HASH`), `SESSION_SIGNING_SECRET`, and `SPREADSHEET_ID` remain inside Apps Script `PropertiesService`.
3. **Authenticated Access:** All patient data endpoints return `401 Unauthorized` without a valid HMAC-SHA256 signed session token.
4. **URL Privacy:** Patient names are only sent inside `POST` bodies and never accepted in URL query parameters.
5. **Read-Only TV Enforcement:** TV pairing tokens and TV passcode tokens carry `role: 'tv'` and are rejected with `403` on all write actions.
6. **Formula Injection Defense:** Patient names starting with `=`, `+`, `-`, or `@` are rejected server-side and client-side, and sheet writes format text columns as `@` (plain text).
