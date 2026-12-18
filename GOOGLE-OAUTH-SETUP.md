# Enable Google sign-in for this PrintKiosk deployment

The Google button is wired to Supabase Auth. It cannot complete authentication until the owner creates a Google **Web application** OAuth client and enters its credentials in the existing Supabase project. These credentials must never be placed in `js/config.js`, HTML, or any downloadable ZIP.

## Values for the current deployment

Use the GitHub Pages project site currently hosting PrintKiosk. The repository path is part of the application return URL; the JavaScript origin is only the host.

- Google Cloud → Authorized JavaScript origins:
  `https://charleswachira.github.io`
- Google Cloud → Authorized redirect URIs (the Supabase callback):
  `https://ptkstyazbtzjqfcglunu.supabase.co/auth/v1/callback`
- Supabase → Authentication → URL Configuration → Redirect URLs:
  `https://charleswachira.github.io/printkiosk/index.html`

## Configure Google Cloud

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select the project that will own PrintKiosk OAuth.
2. Open Google Auth Platform / Clients. Create an OAuth client with application type **Web application**.
3. Add the Authorized JavaScript origin and Authorized redirect URI listed above. The origin is only the scheme plus hostname; do not add `/index.html` to it.
4. Complete the OAuth consent configuration and add the accounts that should be allowed during testing. If the app remains in Testing mode, only the test users you list can sign in.
5. Create the client and copy the Client ID and Client Secret.

## Configure Supabase

1. Open the existing Supabase project `ptkstyazbtzjqfcglunu`.
2. Go to Authentication → Sign In / Providers → Google and enable Google.
3. Paste the Google Web Client ID and Client Secret into the provider fields and save.
4. Open Authentication → URL Configuration. Set the Site URL to `https://charleswachira.github.io/printkiosk/` and add `https://charleswachira.github.io/printkiosk/index.html` to Redirect URLs. Also allow the project root URL if you use it as a return destination.
5. Save and return to PrintKiosk. The app's sign-in screen includes a Google OAuth setup disclosure with the live origin, Supabase callback and app return URL for cross-checking.

## Verification sequence

1. Open the deployed site in a private/incognito browser session.
2. Use **Continue with Google** and select an allowed Google account.
3. Confirm Google returns to `/index.html` and that the dashboard shows the authenticated account.
4. Sign out and repeat with a second allowed account if multi-user access is expected.
5. If it fails, copy the exact error displayed under the Google button. `redirect_uri_mismatch` usually means the Supabase callback was not entered exactly as shown in Google Cloud; `invalid_client` usually means the wrong Client ID/Secret pair was saved; a provider-disabled message means Google is not enabled in Supabase.

Supabase's current Google guide requires a Web application OAuth client, an authorized JavaScript origin, the Supabase callback URI, and the Client ID/Secret in the Supabase Google provider. Supabase's redirect allowlist must also permit the application's `redirectTo` URL. See:

- https://supabase.com/docs/guides/auth/social-sign-in/auth-google
- https://supabase.com/docs/guides/auth/redirect-urls

**Important:** this file provides the exact setup values and sequence. Google sign-in remains an external account configuration task until the owner completes these steps. No client secret is included in this release.
