# Deployment & Setup Guide (Google Sheets + Apps Script + Vercel)

## Step 1: Create the Private Google Spreadsheet

1. Sign in to the clinic Google account (`Google Drive` / `Google Sheets`).
2. Create a new blank Google Spreadsheet (e.g. `VasudevQueue_DB`).
3. **Keep sharing set to Restricted** (only the clinic owner account; never set to "Anyone with the link").
4. Copy the Spreadsheet ID from its URL:
   `https://docs.google.com/spreadsheets/d/<SPREADSHEET_ID>/edit`

## Step 2: Create and Configure Google Apps Script

1. Open [script.google.com](https://script.google.com) (or in the spreadsheet go to **Extensions → Apps Script**).
2. Replace `Code.gs` with the contents of `apps-script/Code.gs`.
3. Enable manifest visibility (**Project Settings → Show "appsscript.json" manifest file in editor**) and replace `appsscript.json` with `apps-script/appsscript.json`.
4. In `Code.gs`, run `setupDatabase('<SPREADSHEET_ID>')` once from the Apps Script Editor:
   - Grant the requested Spreadsheet permissions when prompted.
   - This creates the 4 sheets (`Doctors`, `Patients`, `QueueEvents`, `Settings`), seeds `Dr Varun Agrawal` and `Dr Nayna Goyal`, and initializes secure Script Properties.
5. **Set your clinic passcodes** by running `setClinicPasscodes` in the Apps Script Editor (for example via a temporary helper or the Script Editor runner):
   ```javascript
   function configurePasscodesOnce() {
     setClinicPasscodes('YOUR_STRONG_STAFF_PASSCODE', 'YOUR_TV_ACCESS_CODE');
   }
   ```
   Run `configurePasscodesOnce()`, then delete `configurePasscodesOnce()` so plain passcodes are never saved in source code—only salted SHA-256 hashes remain in **Project Settings → Script Properties**.

## Step 3: Deploy the Apps Script Web App

1. Click **Deploy → New deployment**.
2. Select type: **Web app**.
3. Configure:
   - **Description:** `VasudevQueue API v1`
   - **Execute as:** `Me` (your clinic owner account — keeps the spreadsheet private)
   - **Who has access:** `Anyone` (required so the Vercel browser client can call the API without Google Workspace login cookie blocks; our HMAC session token & passcode check inside `Code.gs` enforces authorization on every patient/queue endpoint).
4. Click **Deploy** and copy the Web App URL (`https://script.google.com/macros/s/.../exec`).

> Note: Never put `SPREADSHEET_ID`, `SESSION_SIGNING_SECRET`, or passcodes into Vercel environment variables. Only the Web App `/exec` URL belongs in `VITE_GOOGLE_SCRIPT_URL`.

## Step 4: Deploy React Frontend to Vercel

1. Push this repository to GitHub/GitLab/Bitbucket (or deploy with Vercel CLI).
2. Create a new Vercel Project importing this repo:
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Add Environment Variable in Vercel (**Settings → Environment Variables**):
   - `VITE_GOOGLE_SCRIPT_URL` = `https://script.google.com/macros/s/.../exec`
4. Deploy. `vercel.json` automatically configures `/tv` SPA routing and security headers (`Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`).

## Step 5: Clinic Reception, HDMI TV & Wi-Fi TV Setup

- **Receptionist PC(s):** Open `https://<your-vercel-app>.vercel.app/`, select **Reception / Staff**, and sign in with your `STAFF_PASSCODE`.
- **HDMI TV:** Click **TV mode** in the header (automatically opens `/tv` with a scoped read-only TV session), drag the window onto the HDMI TV monitor, and press **F11** for fullscreen. Click **Awaaz chalu karein** on **only one** display connected to speakers.
- **Wi-Fi Smart TV / Waiting Area Tablet:**
  1. Open `https://<your-vercel-app>.vercel.app/tv` on the TV browser.
  2. On the receptionist PC, click **Wi-Fi TV jodein → Naya Pairing Code Banayein** to generate a single-use 5-minute 6-character pairing code (or enter the dedicated read-only **TV Passcode**).
  3. On the TV, enter the pairing code and click **Awaaz chalu karein** if that TV has speakers.

## Step 6: Live Multi-Device Verification Checklist (Required Before Production Rollout)

After deploying both Apps Script and Vercel, run these manual live checks across real devices:

1. **Two-browser registration:** Open Reception in Browser A and Browser B; register a patient in A and immediately in B; verify sequential tokens per doctor/day in Google Sheets `Patients` and both UIs.
2. **Simultaneous token & call-next concurrency:** Click **Jodo** and **Agla patient bulao** near-simultaneously in two browsers; verify no duplicate tokens and no skipped patient (`409` conflict alert if stale).
3. **Read-only TV display:** Open `/tv` on a separate Wi-Fi device; verify at most 4 waiting patients per doctor appear, no write controls exist, and direct `POST` attempts with the TV token return `403`.
4. **Announcements:** Enable sound on TV; call next and recall; verify Hindi/English speech plays once per call/recall without repeating on 2.5s polls.
5. **Network interruption:** Temporarily turn Wi-Fi off on TV, register/call a patient from Reception, turn Wi-Fi back on; verify status transitions (`Reconnect…` → `Live Sync`) and TV displays the updated queue without duplicate old announcements.
6. **Public endpoint security check:** Run `curl "<VITE_GOOGLE_SCRIPT_URL>?action=getQueue"` without a token and verify it returns `401 Unauthorized` with zero patient records.
