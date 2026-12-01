import { describe, expect, test, beforeEach } from "bun:test";
import { install, runBackupTick, verifyBackup, resetAll } from "../src/main.ts";

const ACTOR = { role: "PROJECT_ADMIN", endUserId: "u-1" };

describe("verifyBackup outcome", () => {
  beforeEach(() => resetAll());
  const snapshot = () => {
    install({ bridgeId: "gcs-bridge-1", projectId: "acme-prod-1", bucket: "assets-prod", objectPrefix: "bridge/", defaultRegion: "us-central1", mode: "backup" as const, signedUrlTtlSeconds: 3600 });
    const header = {
      createdAtMs: 1_700_000_000_000, sourceVendor: "k9o", sourceFqn: "proj.orders",
      collectionSlug: "orders", rowCount: 2, schemaHash: "deadbeef",
    };
    return runBackupTick("gcs-bridge-1", header, [{ id: 1, name: "Alice" }, { id: 2, name: "Bob" }], ACTOR);
  };

  test("a matching integrity check is verified: rows_affected 0, rows read in notes, nothing written", () => {
    const tick = snapshot();
    const v = verifyBackup("gcs-bridge-1", tick.objectName, tick.encoded, ACTOR);
    expect(v.snapshot.integrityValid).toBe(true);
    expect(v.auditRow.outcome_kind).toBe("verified");
    expect(v.auditRow.rows_affected).toBe(0);
    expect(v.auditRow.notes).toContain("rows=2");
    expect(v.auditRow.statement_hash).toBe("");
  });

  test("a mismatch is conflict_unresolved, never applied, with rows_affected 0", () => {
    const tick = snapshot();
    const v = verifyBackup("gcs-bridge-1", tick.objectName, tick.encoded.replace("Alice", "Mallory"), ACTOR);
    expect(v.snapshot.integrityValid).toBe(false);
    expect(v.auditRow.outcome_kind).toBe("conflict_unresolved");
    expect(v.auditRow.outcome_kind).not.toBe("applied");
    expect(v.auditRow.rows_affected).toBe(0);
  });
});
