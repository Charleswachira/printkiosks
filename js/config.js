/**
 * PrintKiosk public browser configuration.
 * This project uses its public publishable key for browser requests; database access remains protected by RLS. A secret/service_role key
 * must NEVER be placed in this file or shipped to the browser.
 */
export const APP_CONFIG = Object.freeze({
  appName: 'PrintKiosk',
  appVersion: 'pk-20261218-r10.3-full-printer-check',
  currency: 'KES',
  supabaseUrl: 'https://ptkstyazbtzjqfcglunu.supabase.co',
  // Public publishable key. RLS is still required for all application data access; never place a secret/service-role key here.
  supabaseKey: 'sb_publishable_w3Q38JQY83OHcHPu-bi3TQ_Mvi-hTee',
  authRedirectPath: './index.html'
});
