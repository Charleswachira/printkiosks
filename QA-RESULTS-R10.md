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
