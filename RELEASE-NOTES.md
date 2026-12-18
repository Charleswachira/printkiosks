# PrintKiosk R10 — Etlas shop-desk build

## Shop and QR model
- The public customer QR belongs to one shop desk/station, not to a physical printer or one Windows laptop.
- The temporary staff-pairing QR remains a separate five-minute approval code: laptop displays it; admin phone scans it.
- The permanent shop-desk customer QR is released after an approved laptop connector completes its first accepted heartbeat.
- The private order-tracking QR remains per order.
- Customers resolve live queues at scan time. One eligible printer is chosen automatically; multiple eligible printers are offered as a choice. Eligible queues must be physical, mapped to an authorised live agent for the desk, currently present in that agent's report, online and explicitly test-verified.
- A stale/broken printer route no longer blocks other healthy printers at the same desk. Invalid printer routes are skipped while healthy eligible routes remain available.
- Changing, adding or replacing a printer does not change the permanent desk QR.
- Existing `printers.qr_token` values and current order-create/upload/finalize/tracking RPCs are retained. Legacy direct-printer links remain supported.

## Printer operations
- Manual printer registration is explicitly an inventory/profile record only. It stays offline and has no Windows queue mapping until a laptop discovers and links the exact queue.
- A Windows queue mapping records the host agent, queue name, driver/version, port and PnP identity. Changing the hardware/port/driver mapping clears its prior physical-test approval.
- Virtual queues (Fax, OneNote, XPS, Microsoft Print to PDF and other virtual/document-output queues) are blocked from customer printing.
- Physical test confirmation remains a separate owner/manager action after paper is observed coming out of the intended device.

## Customer portal
- Added a safe customer-page preview at `customer.html?preview=1`, accessible from Devices & QR and on a second phone. It uses sample printers and does not upload files, request payment or create jobs.
- Live desk URLs resolve against the shop's current available printer set. When no eligible printer exists the portal gives a clear unavailable message and does not accept an order.
- When one printer's resolver fails, other valid printer routes can still be offered.
- Customer copy is simplified and the Etlas Enterprise contact `0712131275` is shown in the customer help/footer areas.
- Fixed the customer header brand, secure-upload badge and theme control contrast against both light and dark surfaces.

## Windows connector diagnostics
- Reports OS edition/version/build, computer manufacturer/model, CPU, memory, system-drive capacity/free space, uptime, PowerShell version/edition, Print Spooler, active physical network adapters, local IPv4/gateway/DNS configuration, installed printer drivers, Device Manager printer devices, related USB devices, recent PrintService warning metadata and detailed printer queue/driver/port/capability information.
- First connector start writes a readable diagnostic summary to the foreground window or background log. The admin dashboard includes expandable driver, PnP, USB, network and PrintService details.
- Full document names and PrintService event message bodies are not uploaded. Network diagnostics do include private LAN IP/gateway/DNS details and are visible to authorised business users.
- The connector remains a signed-in user-session scheduled task, not a LocalSystem Windows service, to retain access to that Windows user's printer queues.
- Added a one-off `-TestPrinter` mode that prints only a local test page and does not send a heartbeat or claim a customer job.

## Data preservation and deployment
- New migration `202612180001_shop_desk_customer_qr.sql` is additive. It adds/backfills `stations.customer_qr_token` and adds a read-only station resolver. It does not drop/reset business, shop, printer, file, payment or order data and does not replace current print-job RPCs.
- Upload the flat ZIP contents to the root of the existing GitHub Pages repository `charleswachira/printkiosk`.
- The shop-desk customer QR migration has now been applied to the existing Supabase project and verified. For a fresh Supabase project, apply the included migration before relying on permanent desk QR routing.
- Existing Supabase project and Google OAuth integration are retained; Google OAuth client credentials still belong in Google Cloud/Supabase configuration, not in GitHub source.
- Daraja secrets remain in Supabase Edge Function secrets.

## Local verification
- All JavaScript modules and inline HTML scripts parse successfully.
- HTML script/style references resolve to files in the ZIP.
- Manifest JSON parses; stylesheet brace balance is valid.
- QR generation is decoded locally for shop-desk, laptop-pairing and order-tracking URL payloads using the bundled QR engine. This is not a physical phone-camera test.
- Windows PowerShell scripts are statically reviewed only; this environment does not run native Windows PowerShell.
- Live Supabase schema/RLS, Google OAuth, Daraja Sandbox, physical Windows printer queues and actual print output still require acceptance testing on the owner's accounts/devices.


QA RECORD
- See QA-RESULTS-R10.md for exactly what was checked and what still requires live account, Windows, phone-camera and physical printer testing.


## Live database update
- Applied migration `202612180001_shop_desk_customer_qr` to the existing Supabase project on 18 December 2026 (migration history version `20261218133241`).
- Verified 2/2 existing stations have unique permanent customer QR tokens. The resolver returns zero printer routes because the project currently has no online, mapped, physical-test-verified printer. This is the safe expected result until hardware is available.
- The included SQL file matches the hardened live resolver: fixed empty search path, fully qualified database objects, and explicit function grants.


## R10.1 hotfix — Windows installer and desk-QR overview
- Replaced a typographic apostrophe in the PowerShell installer. Windows PowerShell treats curly quotation marks as real string delimiters, which caused the reported unterminated-string parser error.
- Rewrote the removal-script display line using an explicit variable and format string to avoid nested quote ambiguity.
- Advanced the static asset/service-worker build identifier to `pk-20261218-r10.2-diagnostics` so the browser and installed PWA request the repaired connector script instead of a stale cached copy.
- Corrected the Overview setup checklist to detect the permanent shop-desk QR (`stations.customer_qr_token`) after a successful laptop heartbeat rather than checking legacy per-printer QR tokens.
- The website's other dashboard routes were not rewritten in this hotfix. They still need a live signed-in browser acceptance test against the owner's session; no claim is made that this package alone resolves every reported page issue.

## R10.2 diagnostics and connector repair
- Fixed the background installer so it stops the previous scheduled task and its exact agent process before starting the refreshed connector. It verifies that the stale process has exited instead of allowing `IgnoreNew` to preserve old in-memory pairing credentials.
- The setup window waits for the first report response and prints the newly collected diagnostic lines. A task being registered is no longer presented as proof that Supabase accepted the laptop report.
- Expanded Windows inventory to include BIOS/mainboard metadata, RAM module details, all fixed storage volumes and physical disks, in addition to the existing OS, CPU, network, spooler, printer driver, PnP, USB and PrintService inventory.
- Expanded the authenticated admin Devices & QR view with full printer queue configuration, capabilities, port and WMI details, alerts, paper/consumable reporting and queued-job metadata.
- Rebuilt Repair / start connector so it checks the local approved device ID, downloads the current PowerShell agent and installer, terminates stale instances safely, and restarts the existing pairing without creating another QR.
- No Supabase migration was required: the existing report RPC already persists the `p_device_facts` object.


## R10.3 full diagnostics and remote printer checks
- Normalised JSON array-or-object values before rendering printer paper sizes, capabilities, queued jobs and network address fields. The empty-object `wmiPaperSizes` response from Windows PowerShell 5.1 no longer throws during Devices & QR rendering.
- Repaired the service-worker cache path so it synchronously clones an unused response before any asynchronous cache operation. Cache failures are non-fatal and cannot interrupt a successful network response.
- Added a private, credential-checked laptop command queue with manager-only request/result reads. Admin phone actions can request an immediate Windows printer scan, start full diagnostics, or request a test page on a mapped physical queue. The laptop agent polls commands using its existing pairing secret hash.
- The connector now sends the fast printer inventory heartbeat before launching longer BIOS, RAM, storage, network, PnP, driver and PrintService diagnostics in a separate PowerShell job. It uploads the completed report when available and continues servicing printer scans and commands.
- A physical test page is sent only after an explicit manager action and only to a queue re-validated by the laptop as physical. The dashboard asks the attendant to confirm that paper physically came out before marking the printer test-verified.
- Fixed command completion handling so failures are returned to the admin workspace instead of leaving a claimed command without a result.
- Current shop laptop has four virtual queues and zero physical Windows printer queues; therefore the 5/6 checklist (83%) is the correct state until an actual printer is installed, mapped and physically tested.
- Static JavaScript, asset and archive checks are performed for this package. Native Windows PowerShell execution, a live phone-to-laptop command round-trip and physical print output cannot be run in this Linux build environment and remain acceptance tests on the shop laptop.


## R10.4 live reporting and customer QR repair

- Added an immediate lightweight laptop heartbeat before slower Windows queue and hardware discovery.
- Added a focused device report refresh every 5 seconds on device-related views; a separate 30-second refresh handles the wider dashboard figures. This avoids repeatedly querying unrelated business, finance, inventory and order tables for every laptop heartbeat.
- Changed customer portal base resolution to follow the folder serving the current admin page. This supports GitHub Pages project sites, user-site roots and custom-domain roots without forcing `/printkiosk` onto every host.
- Increased the on-screen customer QR size, changed its error-correction level from H to M to reduce excessive matrix density, retained vector output, and added an Open customer page verification action.
- Added `.nojekyll`, a live report progress component, quick OS/version/architecture facts in the initial connector heartbeat and clearer staged-diagnostic messaging.
- No database migration was added.
