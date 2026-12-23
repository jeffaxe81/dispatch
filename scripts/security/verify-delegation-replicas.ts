import { readFileSync } from 'node:fs';
import { delegationMode } from '../../server/administrativeDelegationMode';
export function verifyReplicas(input: unknown) {
  if (!Array.isArray(input) || input.length < 2) throw new Error('At least two replicas required');
  const ids = new Set<string>();
  const modes = input.map(row => {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id.trim() || ids.has(row.id)) throw new Error('Invalid or duplicate replica');
    ids.add(row.id);
    for (const k of ['AXE_RUNTIME_ENV','AXE_DEPLOYMENT_STAGE','AXE_DELEGATION_HOMOLOGATION_ENABLED']) {
      if (typeof row[k] !== 'string') throw new Error('Missing explicit replica setting');
    }
    const mode = delegationMode(row);
    if (mode === 'blocked') throw new Error('Blocked replica mode');
    return JSON.stringify([mode,row.AXE_RUNTIME_ENV,row.AXE_DEPLOYMENT_STAGE,row.AXE_DELEGATION_HOMOLOGATION_ENABLED]);
  });
  if (new Set(modes).size !== 1) throw new Error('Replica configuration mismatch');
  return { replicas: ids.size, consistent: true };
}
if (process.argv[1]?.endsWith('/verify-delegation-replicas.ts')) {
  try { console.log(JSON.stringify(verifyReplicas(JSON.parse(readFileSync(process.argv[2], 'utf8'))))); }
  catch { console.error('Replica configuration rejected'); process.exitCode=1; }
}
