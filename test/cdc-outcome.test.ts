import { describe, expect, test, beforeEach } from "bun:test";
import { install, materialisePubSubMessage, resetAll } from "../src/main.ts";

const ACTOR = { role: "PROJECT_ADMIN", endUserId: "u-1" };

describe("Pub/Sub materialisation outcome", () => {
  beforeEach(() => resetAll());

  test("a consumed message is cdc_consumed with rows_affected 0 and the message id in notes only; a duplicate stays skipped", () => {
    install({ bridgeId: "gcs-bridge-1", projectId: "acme-prod-1", bucket: "assets-prod", objectPrefix: "bridge/", defaultRegion: "us-central1", mode: "bulk_load" as const, signedUrlTtlSeconds: 3600 });
    const msg = { messageId: "msg-777", attributes: { eventType: "OBJECT_FINALIZE" as const, bucketId: "assets-prod", objectId: "in/file.csv" } };
    const first = materialisePubSubMessage("gcs-bridge-1", msg, ACTOR);
    expect(first.auditRow.outcome_kind).toBe("cdc_consumed");
    expect(first.auditRow.rows_affected).toBe(0);
    expect(first.auditRow.notes).toContain("msg-777");
    expect(JSON.stringify(first.triggerPayload)).not.toContain("msg-777");
    const dup = materialisePubSubMessage("gcs-bridge-1", msg, ACTOR);
    expect(dup.auditRow.outcome_kind).toBe("skipped");
    expect(dup.auditRow.rows_affected).toBe(0);
  });
});
