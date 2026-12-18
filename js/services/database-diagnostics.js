import { supabase, isSupabaseConfigured } from '../supabase.js?v=pk-20261218-r10.3-full-printer-check';

// These names are confirmed from the live project's public schema on 9 Dec 2026.
// Never infer or guess columns here; this service performs read-only HEAD checks only.
export const KNOWN_TABLES = Object.freeze([
  { name: 'profiles', group: 'Identity', purpose: 'User profile linked to Supabase Auth' },
  { name: 'organizations', group: 'Workspace', purpose: 'Business / organization records' },
  { name: 'organization_members', group: 'Workspace', purpose: 'User membership and business role records' },
  { name: 'locations', group: 'Workspace', purpose: 'Business branches and locations' },
  { name: 'stations', group: 'Infrastructure', purpose: 'Printing workstations' },
  { name: 'printers', group: 'Infrastructure', purpose: 'Physical printer registrations' },
  { name: 'device_agents', group: 'Infrastructure', purpose: 'Paired computer heartbeats and discovered printers' },
  { name: 'print_jobs', group: 'Operations', purpose: 'Customer print-job records' },
  { name: 'payments', group: 'Operations', purpose: 'Payment records' },
  { name: 'price_profiles', group: 'Commercial', purpose: 'Business pricing profiles' },
  { name: 'audit_logs', group: 'Governance', purpose: 'Audit event records' }
]);

function classifyError(error) {
  const code = String(error?.code ?? '');
  const message = String(error?.message ?? 'Request failed');
  if (code === '42501' || /permission denied|not allowed|row-level security/i.test(message)) {
    return { status: 'restricted', detail: 'Database permission or RLS policy blocked the read-only check.' };
  }
  if (code === 'PGRST205' || code === '42P01' || /could not find the table|does not exist/i.test(message)) {
    return { status: 'not_exposed', detail: 'Table is not visible through the Data API, or is absent from its exposed schema.' };
  }
  if (code === '401' || code === '403' || /unauthorized|jwt/i.test(message)) {
    return { status: 'unauthorized', detail: 'The current session is not authorized for this check.' };
  }
  return { status: 'error', detail: message };
}

export async function inspectKnownTables() {
  if (!isSupabaseConfigured || !supabase) throw new Error('Supabase could not be initialized.');
  return Promise.all(KNOWN_TABLES.map(async table => {
    try {
      const { count, error } = await supabase
        .from(table.name)
        .select('*', { head: true, count: 'estimated' });
      if (error) {
        const issue = classifyError(error);
        return { ...table, status: issue.status, detail: issue.detail, count: null };
      }
      return { ...table, status: 'reachable', detail: 'Read-only API check succeeded for this signed-in user.', count };
    } catch (error) {
      return { ...table, status: 'error', detail: String(error?.message ?? error), count: null };
    }
  }));
}
