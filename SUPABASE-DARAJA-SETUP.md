# PrintKiosk · Supabase and Daraja activation

This release includes the payment code, database migration, and a PowerShell deployment helper. It does not connect to or deploy into your Supabase account from this ZIP; the deployment helper uses your own Supabase CLI login. Existing business and printer records are not reset.

## Before starting

You need a Windows computer, the Supabase CLI, and Owner/Administrator access to the existing project `ptkstyazbtzjqfcglunu`. You also need the database password for the existing Supabase project. For Daraja, obtain the credentials for the correct M-Pesa Paybill or Till product in the Safaricom Daraja Developer Portal. The official portal is [developer.safaricom.co.ke](https://developer.safaricom.co.ke/).

A Daraja setup is **not one key**. STK Push requires the Consumer Key, Consumer Secret, business shortcode, and Lipa na M-Pesa Passkey. You must also select Sandbox or Production and the right transaction type (`CustomerPayBillOnline` for Paybill or `CustomerBuyGoodsOnline` for Till). The script generates a separate random callback-verification token automatically.

## Deploy in one assisted run

1. Extract the PrintKiosk ZIP. Keep the `supabase` folder and `DEPLOY-PRINTKIOSK-SUPABASE.ps1` in their original positions.
2. Install the Supabase CLI using the current official [CLI installation guide](https://supabase.com/docs/guides/cli/getting-started). The CLI also needs a Supabase Personal Access Token (PAT); create one from [Supabase Account → Access Tokens](https://supabase.com/dashboard/account/tokens) if you have not already authenticated the CLI.
3. Open PowerShell in the extracted folder. If Windows blocks the script, use a normal user PowerShell window and run:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\DEPLOY-PRINTKIOSK-SUPABASE.ps1
   ```

4. The helper checks whether the Supabase CLI is already authenticated. If not, it asks you to sign in with a Personal Access Token. On the first project link, enter the existing database password when asked. The script applies all pending migration files in this project folder, including the additive shop-desk QR migration, securely prompts for the Daraja fields, stores them as Edge Function secrets, and deploys `mpesa-stk-push`, `mpesa-query`, and `mpesa-callback`.
5. The script removes its temporary local secrets file when finished. Do not copy the secrets into `js/config.js`, HTML, JavaScript, the GitHub Pages website, or this ZIP.
6. Deploy the ZIP contents to the existing GitHub Pages repository at `https://github.com/charleswachira/printkiosk`. Upload the website contents to the repository root (not a nested folder).

## How payment verification works

- A business owner or manager opens and checks the customer PDF, agrees the final whole-KES quote, and requests an STK prompt.
- The server validates business membership and the print-job-to-business relationship before calling Daraja. The browser never receives the Consumer Secret or Passkey. Each printer receives a unique UUID v4 customer token (36 characters, with 122 bits of randomness); missing tokens on existing printer records are backfilled by the second additive migration.
- Safaricom calls the public callback URL with a one-time callback token. The callback validates the order, amount, phone, receipt and then queries the STK request with Safaricom before setting the order to paid.
- Managers can use **Check M-Pesa status** when a callback has not reached PrintKiosk. Only a successful query result marks the attempt paid. If Safaricom never returned a CheckoutRequestID, the attempt is held as pending and blocks another prompt; a manager must check the merchant statement / Safaricom support before retrying so a customer is not charged twice.
- The print dispatch still requires `print_jobs.status = paid`, a ready physical printer, and the shop laptop connector. A failed/cancelled STK request is not revenue.
- A cash payment can still be confirmed manually using the explicitly labelled cash workflow. M-Pesa must not be marked paid through that cash control.

Safaricom's Daraja integration documentation is available from the [Daraja Developer Portal](https://developer.safaricom.co.ke/). Safaricom's integration material describes the STK Push callback flow and notes that failed callback delivery is not necessarily repeated; the transaction-status query is the recovery path. See the [Safaricom M-Pesa integration document](https://www.safaricom.co.ke/images/Downloads/Tender_Documents/EOI_Safaricom_M-PESA_Integration_V1_002.pdf).

## Test in Sandbox before live use

Use your Daraja Sandbox app and test phone instructions. Confirm all of these before switching `MPESA_ENV` to `production`: the phone receives the prompt, customer cancellation is recorded as cancelled, a successful sandbox transaction is marked paid, a delayed callback can be recovered with **Check M-Pesa status**, a failed request is not marked paid, and only the correct business managers can initiate or query payment. Confirm the corresponding receipt is visible in the Payments page when Safaricom returns it.

Do not use live customer money until Safaricom has approved your production shortcode and credentials and the end-to-end sandbox tests pass. Refunds and reversals are deliberately not automatic in this release; handle them through your merchant process and record the operational action separately.
