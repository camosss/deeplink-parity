import type { Finding, UnresolvedHost } from '../types.js'

/** An unresolved host is skipped, and saying so keeps the skip from reading as a pass. */
export function unresolvedFindings(unresolved: UnresolvedHost[], source: string): Finding[] {
  return unresolved.map((u) => ({
    severity: 'warn' as const,
    rule: 'host-unresolved',
    message: `Could not resolve host ${u.raw}`,
    detail: `${u.reason}. This host was skipped.`,
    source,
  }))
}
