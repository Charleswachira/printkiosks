PRINTKIOSK R10 RELEASE CHECKS

Baseline: PrintKiosk_GitHub_Syntax_Fix.zip (last build confirmed working by the owner).
Release: R10 shop-desk QR / Etlas Enterprise contact update.
Hosting target: https://charleswachira.github.io/printkiosk/

STATIC CHECKS PASSED
- All 14 JavaScript modules and the service worker pass Node.js syntax parsing.
- All 5 non-empty inline HTML scripts pass Node.js syntax parsing.
- All local HTML asset references resolve in this release folder.
- Web app manifest parses as JSON.
- All 19 CSS files have balanced braces.
- No duplicate HTML IDs were found in the page files.
- QR payloads generated with the bundled PrintKiosk QR engine were rasterised and decoded locally for the shop-desk link, temporary laptop-pairing link and order-tracking link.
- Preview mode is wired to sample printer data and blocks upload/order creation.
- The ZIP is checked for archive integrity before hand-off.

IMPLEMENTATION NOTES
- The permanent public customer QR belongs to a shop desk/station, not one printer.
- Printer routing is resolved dynamically from the paired laptop's latest report. A printer must be physically discovered, mapped to the correct agent and queue, online, non-virtual and physically test-verified.
- If one queue is unavailable, the customer page can still offer other verified queues. One ready printer is selected automatically; multiple ready printers are offered as a choice.
- Manual printer registration creates an offline inventory profile only. It does not install a driver, prove hardware presence or activate customer orders.
- The additive SQL migration retains existing business, shop, printer, order, file and payment records. It must be reviewed and applied to the existing Supabase project before the permanent desk QR resolver can work.
- PowerShell now collects additional Windows, hardware, network, driver, Device Manager, USB, PrintService warning and printer queue diagnostics.

NOT CLAIMED AS TESTED HERE
- Native Windows PowerShell execution and Task Scheduler installation (this build environment is not Windows).
- Live Supabase schema/RLS/RPC execution or deployment of the new migration.
- Google OAuth, Daraja Sandbox or production payment transactions.
- Physical printer output or live phone-camera scans.
- Full browser visual acceptance on the owner's laptop and phones. A headless browser screenshot attempt did not complete in this environment.

PRIVACY NOTE
- Authorized business users can view laptop diagnostics. The connector reports private LAN IPv4 addresses, gateways and DNS configuration, device/driver inventory and hardware identifiers where Windows exposes them. It does not upload document names or full PrintService event messages; queue telemetry is limited to job metadata. Only install the connector on a device the business owns or is authorized to manage.


## Live Supabase deployment verification — 18 December 2026

- Applied `202612180001_shop_desk_customer_qr` to the existing project `ptkstyazbtzjqfcglunu` using the Supabase migration operation. The migration history now contains the applied entry (recorded version `20261218133241`).
- Verified both existing shop stations now have non-null, distinct `customer_qr_token` values (2/2). Existing station and printer records were retained.
- Called `resolve_printkiosk_station` for both existing desk tokens. Both return the correct desk identity and an empty `printer_tokens` array while there are no currently online, mapped, physically test-verified printers.
- Verified the resolver has exactly one function definition, uses an empty fixed `search_path`, and is executable by `anon` and `authenticated` for the public customer QR flow. Its SECURITY DEFINER status is intentional because it must safely inspect private routing data while exposing only eligible public route tokens.
- Supabase security checks still report pre-existing SECURITY DEFINER exposure warnings on multiple other RPCs and leaked-password protection disabled. Those unrelated functions/settings were not modified because changing their grants without reviewing every client call could break pairing, printing, tracking or payments.

## Still requires owner-device acceptance testing

Live database migration and resolver checks are complete. The live GitHub Pages deployment, Google OAuth, Daraja sandbox transaction, Windows connector execution, real phone-camera QR scan and physical printer output have not been tested from this environment. The current database has no online verified physical printer, so the customer page must correctly show the shop as unavailable until real hardware is connected and test-printed.


## R10.1 hotfix checks
- Corrected the Windows PowerShell smart-quote defect that caused the install script parser error at line 23.
- Confirmed the installer has no typographic quotation characters and the file is saved as UTF-8 with BOM for Windows PowerShell 5.1.
- Confirmed the Overview QR setup step now reads the shop-desk QR token and live agent heartbeat.
- JavaScript syntax, local asset references, manifest JSON and ZIP integrity are rechecked in this hotfix.
- Native Windows PowerShell execution, Task Scheduler installation and the reported live dashboard navigation issue are not certified by this environment. The reported dashboard error still needs its exact browser message / console output for a reliable repair.


## R10.3 full printer-check QA
- `app.js` array normalisation handles `[]`, `{}`, scalar strings and null values before printer diagnostics call `.join()` or `.map()`. The date formatter now passes validated Date objects, fixing invalid-date render failures.
- Service-worker network response caching clones synchronously and treats cache writes as best-effort.
- Laptop command SQL is recorded as migrations `20261218160816` / `agent_commands_full_printer_check` and `20261218161246` / `agent_command_expiry_recovery`; manager request and result RPC permissions were inspected after deployment. Pending/claimed commands expire safely after two minutes and are not replayed automatically if they were physical test requests.
- The live device record reported hardware facts successfully: HP ProBook 11 G2, Windows 10 Home build 19045, Intel i3-6100U, memory/storage/network details, printer driver inventory and four blocked virtual queues. No physical queue was reported. The live agent remained on `r10.2-diagnostics` when the R10.3 source was packaged.
- R10.3 checks both installed spooler queues and present Plug-and-Play printer-like hardware on startup and on admin-requested scans. Hardware visibility without an installed queue is reported separately; neither PnP presence nor queue detection alone makes a printer customer-ready.
- Static QA run after the final edits: 135 checks passed, zero failed. These include Node syntax checks for JavaScript modules and inline scripts, local HTML asset references, manifest JSON, CSS brace balance, app/service-worker repair assertions and representative `asList` test vectors. PowerShell source strings/comments/brackets were statically balanced. The ZIP archive integrity test passed.
- Supabase migration records and RPC execute privileges were checked after both R10.3 migrations were applied. No customer-facing table or existing business data was reset.
- Not verified in this environment: native Windows PowerShell parser/runtime, Windows command polling end-to-end, USB/Wi-Fi hardware detection on a physical printer, and actual paper output. Do not treat package checks as proof of these live operations.
