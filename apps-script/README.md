# Apps Script Backend (`Code.gs`)

1. Open your **private** Google Spreadsheet → **Extensions → Apps Script**.
2. Paste `Code.gs` and `appsscript.json`.
3. Run `setupDatabase()` once to initialize `Doctors`, `Patients`, `QueueEvents`, and `Settings`.
4. Run a temporary function calling `setClinicPasscodes('<staffPasscode>', '<tvPasscode>')`, then delete that temporary function.
5. Deploy as **Web app** (`Execute as: Me`, `Who has access: Anyone`) and paste the `/exec` URL into Vercel's `VITE_GOOGLE_SCRIPT_URL`.

See [../docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md) for full details.
