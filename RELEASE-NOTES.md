# PrintKiosk R7 — Auth, pairing and operator experience repair

## What changed

- Pairing QR rendering now happens locally before the Supabase pairing RPC. The QR is visibly marked **NOT ACTIVE** until the backend acknowledges the pairing session. This distinguishes QR engine failures from missing/denied Supabase RPCs.
- Pairing errors now identify common causes: missing `begin_printkiosk_laptop_pairing` function, permission/RLS denial, missing auth context, network failures and missing QR engine asset.
- Pairing QR uses a secure UUID fallback for browsers that expose Web Crypto but not `crypto.randomUUID`. Polling starts only after the backend confirms activation.
- Device role detection now reads mobile OS/platform signals before viewport fallback. Android/iOS and iPad desktop mode are treated as admin-phone/tablet roles; Windows touch laptops remain laptop roles. Manual overrides remain available, with a reset-to-automatic control.
- Google OAuth error feedback now distinguishes disabled provider, bad client credentials, origin mismatch and callback mismatch. The login screen displays the exact current app origin/return URL and the Supabase callback URL to register. The browser now relies on Supabase’s automatic OAuth redirect rather than attempting a second competing navigation. A dedicated `GOOGLE-OAUTH-SETUP.md` documents the required owner-side setup.
- Settings now includes working per-device theme selection, comfortable/compact density, reduced motion, high contrast, default landing page and optional automatic dashboard refresh.
- Added a Ctrl+K / Command+K quick launcher for main PrintKiosk areas.
- Reworked the sign-in experience with a workflow preview, more refined auth card and a visible Google OAuth setup guide.
- Bumped the service-worker cache to R7 and added the new assets to precache.

## What still requires account-owner configuration

Google OAuth cannot be activated by website JavaScript alone. A Google Web OAuth Client ID and Client Secret must be created in Google Cloud, enabled in Supabase Authentication → Sign In / Providers → Google, and the exact callback/return URLs must be allowlisted. Do not put the Google Client Secret into the website.

The laptop pairing page calls the existing database RPC `begin_printkiosk_laptop_pairing` and status RPC `get_printkiosk_laptop_pairing_status`. Those RPCs are not defined in this package's migrations; the R7 page now reports a missing or denied RPC explicitly rather than silently leaving a blank QR card.

## Verification boundary

QR engine generation was tested locally for the staff-pairing, customer-printer and private order-tracking URL shapes; each generated QR image was decoded back to its exact URL. Device-role detection was exercised against Android mobile, Android desktop-mode, iPad desktop-mode, Windows touch-laptop and manual-override cases. JavaScript syntax, stylesheet/asset references, duplicate HTML IDs, service-worker asset references and ZIP integrity are checked. This environment cannot access the user's live Supabase dashboard, Google Cloud OAuth settings, Netlify deployment, Safaricom credentials or a physical Windows printer. A real Google redirect/callback and real pairing approval therefore remain live integration tests, not claims of local success.
