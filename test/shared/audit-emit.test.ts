import { describe, expect, test } from "bun:test";
import { buildAuditLedgerRow, hashStatementSync, type WriteOutcomeKind } from "../../src/shared/audit-emit.ts";

describe("buildAuditLedgerRow", () => {
  test("applied outcome populates rows + statement_hash", () => {
    const row = buildAuditLedgerRow(
      "b1",
      "public.users",
      "update",
      { kind: "applied", statement: "UPDATE public.users SET x=1", rowsAffected: 1 },
      "stack_won",
      { role: "PROJECT_END_USER", endUserId: "u-1" },
      { vendorPosition: "16/B374D848", nowMs: 1700000000000 },
    );
    expect(row.bridge_id).toBe("b1");
    expect(row.vendor_table_fqn).toBe("public.users");
    expect(row.op).toBe("update");
    expect(row.outcome_kind).toBe("applied");
    expect(row.resolution).toBe("stack_won");
    expect(row.rows_affected).toBe(1);
    expect(row.statement_hash.length).toBe(16);
    expect(row.vendor_position).toBe("16/B374D848");
    expect(row.actor_role).toBe("PROJECT_END_USER");
    expect(row.end_user_id).toBe("u-1");
    expect(row.occurred_at_ms).toBe(1700000000000);
  });

  test("built outcome carries no rows and is not recorded as applied", () => {
    const row = buildAuditLedgerRow(
      "b1",
      "public.users",
      "update",
      { kind: "built", statement: "UPDATE public.users SET x=1" },
      "stack_won",
      { role: "PROJECT_END_USER", endUserId: "u-1" },
      { nowMs: 1700000000000 },
    );
    expect(row.outcome_kind).toBe("built");
    expect(row.rows_affected).toBe(0);
    expect(row.statement_hash.length).toBe(16);
  });

  test("verified outcome: rows_affected 0, row count in notes, nothing written", () => {
    const row = buildAuditLedgerRow(
      "b1",
      "public.users",
      "verify",
      { kind: "verified" },
      "no_conflict",
      { role: "system", endUserId: "" },
      { notes: "rows read: 42", nowMs: 1700000000000 },
    );
    expect(row.outcome_kind).toBe("verified");
    expect(row.rows_affected).toBe(0);
    expect(row.notes).toBe("rows read: 42");
    expect(row.statement_hash).toBe("");
  });

  test("cdc_consumed outcome records rows_affected 0", () => {
    const row = buildAuditLedgerRow(
      "b1",
      "public.users",
      "cdc",
      { kind: "cdc_consumed" },
      "no_conflict",
      { role: "system", endUserId: "" },
      { vendorPosition: "16/B374D848" },
    );
    expect(row.outcome_kind).toBe("cdc_consumed");
    expect(row.rows_affected).toBe(0);
  });

  test("WriteOutcomeKind is exhaustively handled (type-level)", () => {
    const describeKind = (k: WriteOutcomeKind): string => {
      switch (k) {
        case "applied":
        case "built":
        case "verified":
        case "conflict_resolved":
        case "conflict_unresolved":
        case "skipped":
        case "cdc_consumed":
          return k;
        default: {
          const unreachable: never = k;
          return unreachable;
        }
      }
    };
    const kinds: WriteOutcomeKind[] = ["applied", "built", "verified", "conflict_resolved", "conflict_unresolved", "skipped", "cdc_consumed"];
    expect(kinds.map(describeKind)).toEqual(kinds);
  });

  test("conflict_unresolved leaves statement_hash empty", () => {
    const row = buildAuditLedgerRow(
      "b1",
      "public.users",
      "update",
      { kind: "conflict_unresolved", reason: "policy missing fields" },
      "no_conflict",
      { role: "system", endUserId: "" },
    );
    expect(row.outcome_kind).toBe("conflict_unresolved");
    expect(row.rows_affected).toBe(0);
    expect(row.statement_hash).toBe("");
    expect(row.notes).toMatch(/missing fields/);
  });

  test("notes override beats outcome reason", () => {
    const row = buildAuditLedgerRow(
      "b1",
      "x.y",
      "delete",
      { kind: "skipped", reason: "default reason" },
      "no_conflict",
      { role: "x", endUserId: "x" },
      { notes: "override note" },
    );
    expect(row.notes).toBe("override note");
  });
});

describe("hashStatementSync", () => {
  test("deterministic", () => {
    const a = hashStatementSync("SELECT 1");
    const b = hashStatementSync("SELECT 1");
    expect(a).toBe(b);
    expect(a.length).toBe(16);
  });

  test("different inputs differ", () => {
    expect(hashStatementSync("SELECT 1")).not.toBe(hashStatementSync("SELECT 2"));
    expect(hashStatementSync("")).toBe(hashStatementSync(""));
  });
});
