// Copy of @k9o-ext/bridge-shared 1.2.3 at b7f579e (one source). Do not edit here.
/**
 * audit-emit — vendor-agnostic audit-ledger row synthesis.
 *
 * Pattern I Bridges emit an audit-ledger row for every CDC consumption tick +
 * every write-back attempt (success / conflict / failure). The row shape is
 * uniform across vendors; the platform applicator computes the chain_hash
 * post-emission for transparency-anchor inclusion.
 *
 * Lifted from k9o-postgres-bridge (writer.ts) with field-name
 * genericisation (pg_table_fqn → vendor_table_fqn; pg_lsn → vendor_position).
 * v1.2.0: target_table_fqn renamed → vendor_table_fqn for consistency with
 * migration-ddl.ts canonical schema + per-Bridge vendorTargetFqn camelCase in
 * writer-conflict.ts WriteBackRequest (single canonical name across substrate
 * resolves runtime drift where INSERT would fail with column-not-found).
 */

/**
 * Generic write-back outcome shape — vendor Bridges narrow this to their
 * concrete kinds.
 *
 * "built" means a statement or operation was synthesised but nothing was
 * executed; `rowsAffected` is absent. "applied" means it ran and
 * `rowsAffected` is the count the vendor reported.
 *
 * "verified" means an integrity check that read and matched; nothing was
 * written. It carries no `rowsAffected`, and its audit row has
 * `rows_affected: 0`. The number of rows read goes in `notes`, never in
 * `rows_affected`.
 *
 * "cdc_consumed" is the kind for an inbound event consumed without a write;
 * its audit row has `rows_affected: 0`.
 */
export type WriteOutcomeKind =
  | "applied"
  | "built"
  | "verified"
  | "conflict_resolved"
  | "conflict_unresolved"
  | "skipped"
  | "cdc_consumed";

/** Outcome detail — at least one of statement, rowsAffected, reason will be present. */
export type WriteOutcome = {
  kind: WriteOutcomeKind;
  statement?: string;
  rowsAffected?: number;
  reason?: string;
};

/**
 * AuditLedgerRow — one row per write-back attempt + every CDC consumption tick.
 *
 * Composes with the transparency-anchor chain via `chain_hash` (set by
 * platform applicator at write time; this module emits the row shape only).
 *
 * snake_case field names for direct vendor-side table-insert compatibility.
 */
export type AuditLedgerRow = {
  bridge_id: string;
  vendor_table_fqn: string;
  op: string;
  outcome_kind: WriteOutcomeKind;
  resolution: string;        // stack_won | vendor_won | merged | no_conflict | (writer-only outcomes)
  rows_affected: number;
  statement_hash: string;    // hex digest of the canonical SQL statement
  actor_role: string;
  end_user_id: string;
  vendor_position: string;   // empty for write-back; LSN/binlog/oplog-ts for CDC consumption
  notes: string;
  occurred_at_ms: number;
};

/**
 * buildAuditLedgerRow — synthesise an `audit_ledger` row for an outcome.
 *
 * Pass the outcome from a write-back attempt or the position cursor advancement
 * from a CDC consumer tick. The platform applicator adds the chain_hash
 * post-this-call by hashing this row against the previous one in the ledger.
 */
export function buildAuditLedgerRow(
  bridgeId: string,
  vendorTableFqn: string,
  op: string,
  outcome: WriteOutcome,
  resolution: string,
  actor: { role: string; endUserId: string },
  options?: {
    vendorPosition?: string;
    notes?: string;
    nowMs?: number;
  },
): AuditLedgerRow {
  const statement = outcome.statement ?? "";
  return {
    bridge_id: bridgeId,
    vendor_table_fqn: vendorTableFqn,
    op,
    outcome_kind: outcome.kind,
    resolution,
    rows_affected: outcome.rowsAffected ?? 0,
    statement_hash: statement ? hashStatementSync(statement) : "",
    actor_role: actor.role,
    end_user_id: actor.endUserId,
    vendor_position: options?.vendorPosition ?? "",
    notes: options?.notes ?? outcome.reason ?? "",
    occurred_at_ms: options?.nowMs ?? Date.now(),
  };
}

/**
 * hashStatementSync — synchronous tiny hash for statement identification in
 * the audit ledger. Not cryptographically secure — chain_hash uses SHA-256
 * on the platform side; this is just for grouping equivalent statements.
 *
 * Lifted verbatim from postgres-bridge writer.ts.
 */
export function hashStatementSync(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (((h2 >>> 0) * 0x100000000 + (h1 >>> 0)) >>> 0).toString(16).padStart(16, "0");
}
