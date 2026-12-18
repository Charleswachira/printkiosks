# PrintKiosk R6 repair build — 16 December 2026

## What this build changes

### Colour themes
- The dashboard/authentication screen, customer portal, laptop pairing page and phone approval page use one saved `printkiosk-theme` preference.
- Legacy stylesheet variables (`--page-bg`, `--border`, `--surface-muted`, `--surface`, `--ink`, `--v4-*` and shadow tokens) are mapped to the shared light/dark palette so older components do not fall back to unrelated light colours.
- Header theme controls, form controls, customer ticket cards, device panels, agent panels and pairing controls have explicit theme surfaces and text colours.
- The preference is applied before the first page paint and the service-worker cache has a new build identifier.

### Device roles and QR codes
There are three deliberately separate QR purposes:
1. **Staff laptop-pairing QR:** created on the shop laptop, scanned by the admin phone, expires after five minutes and is only for approving that computer.
2. **Customer printer QR:** one permanent token per physical printer. A QR can be created as soon as the printer record exists, but an unverified label is prominently marked staff-only. Display it to customers only after the shop laptop is online, the exact Windows queue is linked and a test page has physically printed. Reopening the QR card after verification prints the same permanent token.
3. **Private order-tracking QR:** created for an individual customer order and opens that order's tracking page.

- The admin phone is presented as scanner/approver; the shop laptop is presented as QR display and printer connector. Browser detection is overridden only through an explicit per-device role switch, useful for unusual tablet/desktop browser modes.
- Virtual queues such as Print to PDF, XPS and Fax cannot receive customer QR labels.
- Existing printer rows receive a stable customer token through an additive SQL migration or first-open compare-and-set update. No printer ID is exposed as the public customer token.

### Customer order journey
- Customers scan a printer-specific QR, see the exact business/shop/printer destination, enter contact details, select a PDF and print preferences, then review before submission.
- PDF extension, file signature, file size, Kenyan mobile number, page count and copy count are validated before the order RPC.
- After the server creates a job, upload/finalize retries continue against that same job and storage path; the interface does not create a second order simply because an upload response was lost.
- If the create-order RPC response is ambiguous, the browser blocks a repeat submission and instructs the customer to ask the shop to check before clearing the warning.
- The customer receives an order reference, private tracking QR/link and status timeline after the upload is confirmed.

### M-Pesa
- Server-side STK Push, callback verification and transaction-status query Edge Function source is included, along with an additive payment ledger migration.
- The browser cannot mark an STK request paid. Ambiguous requests without a provider checkout ID remain pending to reduce duplicate-charge risk.
- The Windows PowerShell helper links the existing Supabase project, applies the two additive migrations, stores Daraja credentials as Edge Function secrets and deploys the three functions.

## Validation actually performed
- `node --check` passed for all bundled JavaScript files and the service worker.
- Static checks found no missing local JS/CSS/image references in the four HTML entry pages and no duplicate HTML IDs.
- CSS brace-balance checks passed for every bundled stylesheet, and every referenced custom property has a definition.
- The four HTML entry pages have no duplicate IDs or missing local script, stylesheet or image references.
- The service-worker app-shell list was checked against the files in this package; all listed assets exist.
- The bundled QR engine generated a customer-printer URL, a temporary laptop-approval URL (including its URL fragment), and a private order-tracking URL. Each SVG was rasterised and decoded; all three decoded values exactly matched their original URLs.

## What has NOT been verified
- A live browser-rendered visual regression test could not be run here because the available browser runtime was blocked by the environment. Therefore visual perfection across actual Android, iOS and desktop browsers is **not claimed**.
- This package has not been deployed to the live Netlify or Supabase projects from this workspace.
- The authenticated live Supabase schema/RPC/storage policies were not available for an end-to-end test. The original ZIP did not include the original schema migrations, so this package does not replace or recreate existing business/order tables or assume their full definitions.
- The Edge Function TypeScript was inspected but was **not** type-checked or executed in a Deno runtime here.
- A physical Windows printer test, a real customer PDF upload against the live bucket, and a Safaricom Daraja Sandbox callback/query cycle have not been performed.

Treat this as a repaired candidate build, not a production-certified release, until the deployment and acceptance tests in `START-HERE.txt` and `SUPABASE-DARAJA-SETUP.md` pass.

## Additive database updates
- `202612160001_mpesa_payment_attempts.sql` adds the server-managed M-Pesa attempt ledger and a one-active-request constraint per order.
- `202612160002_printer_customer_qr_tokens.sql` adds/backfills a permanent UUID customer token on every printer and sets a default for new printer rows.
- Neither migration drops or resets existing organizations, shops, stations, printers, orders, customer files or documents.
