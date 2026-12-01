import { describe, test, expect, beforeEach } from "bun:test";
import {
  validateBucketName, validateProjectId, validateRegion, validateObjectPrefix,
  validateGcsConfig, parseServiceAccountJson, redactServiceAccountJson,
  SIGNED_URL_MAX_TTL_SECONDS, type GcsConnectionConfig,
} from "../src/auth.ts";
import {
  install, uninstall, resetAll, getMode,
  objectNameToPosition, runBulkLoadTick, runBackupTick, verifyBackup,
  materialisePubSubMessage, buildSignedUrlRequest, buildResumableUploadInit,
  buildLifecycleRuleSet, type PubSubMessage,
} from "../src/main.ts";
import { getCanonicalBridgeStateDdlUp, getCanonicalBridgeStateDdlDown, ALL_BRIDGE_TABLES } from "../src/migrations.ts";
import { manifest } from "../manifest.ts";

const ACTOR = { role: "PROJECT_ADMIN", endUserId: "u-1" };

function baseConfig(over: Partial<GcsConnectionConfig> = {}): Partial<GcsConnectionConfig> {
  return {
    bridgeId: "gcs-bridge-1",
    projectId: "acme-prod-1",
    bucket: "assets-prod",
    objectPrefix: "bridge/",
    defaultRegion: "us-central1",
    mode: "bulk_load",
    signedUrlTtlSeconds: 3600,
    pubsubPollIntervalSeconds: 60,
    ...over,
  };
}

const SA_JSON = JSON.stringify({
  // A placeholder in PEM shape, assembled at runtime so no literal in the source reads as a key block.
  private_key: ["-----BEGIN ", "PRIVATE KEY-----"].join("") + "\nMIIB\n" + ["-----END ", "PRIVATE KEY-----"].join("") + "\n",
  client_email: "svc@acme-prod-1.iam.gserviceaccount.com",
  token_uri: "https://oauth2.googleapis.com/token",
  project_id: "acme-prod-1",
});

beforeEach(() => resetAll());

describe("auth validators", () => {
  test("valid bucket / project / region", () => {
    expect(() => validateBucketName("assets-prod.1")).not.toThrow();
    expect(() => validateProjectId("acme-prod-1")).not.toThrow();
    expect(() => validateRegion("us-central1")).not.toThrow();
    expect(() => validateRegion("eu")).not.toThrow();
  });
  test("rejects goog-prefixed + google-containing buckets", () => {
    expect(() => validateBucketName("goog-bucket")).toThrow();
    expect(() => validateBucketName("my-google-bucket")).toThrow();
    expect(() => validateBucketName("ab")).toThrow();
  });
  test("object prefix accepts empty + conservative subset", () => {
    expect(() => validateObjectPrefix("")).not.toThrow();
    expect(() => validateObjectPrefix("bad space")).toThrow();
  });
  test("config validation fills defaults + bounds TTL", () => {
    const c: Partial<GcsConnectionConfig> = {
      bridgeId: "gcs-bridge-1", projectId: "acme-prod-1", bucket: "assets-prod", objectPrefix: "bridge/",
    };
    validateGcsConfig(c);
    expect(c.defaultRegion).toBe("us-central1");
    expect(c.mode).toBe("bulk_load");
    expect(c.signedUrlTtlSeconds).toBe(3600);
    expect(() => validateGcsConfig(baseConfig({ signedUrlTtlSeconds: SIGNED_URL_MAX_TTL_SECONDS + 1 }))).toThrow();
    expect(() => validateGcsConfig(baseConfig({ bridgeId: "" }))).toThrow();
  });
  test("parse service account JSON; reject malformed + missing fields", () => {
    const sa = parseServiceAccountJson(SA_JSON);
    expect(sa.client_email).toContain("gserviceaccount.com");
    expect(sa.project_id).toBe("acme-prod-1");
    expect(() => parseServiceAccountJson("{not json")).toThrow();
    expect(() => parseServiceAccountJson(JSON.stringify({ client_email: "x" }))).toThrow();
  });
  test("redaction masks private key", () => {
    const r = redactServiceAccountJson({ private_key: "secretkey", client_email: "svc@x" });
    expect(r["private_key"]).toBe("****");
    expect(r["client_email"]).toBe("svc@x");
  });
});

describe("install + mode dispatch", () => {
  test("install / getMode / uninstall", () => {
    install(baseConfig());
    expect(getMode("gcs-bridge-1")).toBe("bulk_load");
    expect(uninstall("gcs-bridge-1")).toBe(true);
    expect(() => getMode("gcs-bridge-1")).toThrow();
  });
  test("position monotonic on offset", () => {
    const p0 = objectNameToPosition("reports/a.csv", 0);
    const p1 = objectNameToPosition("reports/a.csv", 9);
    expect(p1.numeric > p0.numeric).toBe(true);
  });
});

describe("bulk_load + backup", () => {
  test("parses CSV", () => {
    install(baseConfig({ mode: "bulk_load" }));
    const r = runBulkLoadTick("gcs-bridge-1", "in.csv", "x,y\n1,2", "csv");
    expect(r.rows.length).toBe(1);
    expect(r.columns).toEqual(["x", "y"]);
  });
  test("backup encode + verify round-trips", () => {
    install(baseConfig({ mode: "backup" }));
    const header = {
      createdAtMs: 1_700_000_000_000, sourceVendor: "k9o", sourceFqn: "proj.users",
      collectionSlug: "users", rowCount: 1, schemaHash: "abc",
    };
    const res = runBackupTick("gcs-bridge-1", header, [{ id: 1 }], ACTOR);
    expect(res.objectName).toContain("users");
    expect(res.auditRow.op).toBe("backup");
    const v = verifyBackup("gcs-bridge-1", res.objectName, res.encoded, ACTOR);
    expect(v.snapshot.integrityValid).toBe(true);
  });
  test("mode mismatch throws", () => {
    install(baseConfig({ mode: "bulk_load" }));
    expect(() => runBackupTick("gcs-bridge-1", {
      createdAtMs: 1, sourceVendor: "k9o", sourceFqn: "f", collectionSlug: "c", rowCount: 0, schemaHash: "h",
    }, [], ACTOR)).toThrow();
  });
});

describe("Pub/Sub materialisation + dedup", () => {
  test("first delivery materialises; duplicate is skipped (at-least-once dedup)", () => {
    install(baseConfig());
    const msg: PubSubMessage = {
      messageId: "m-1",
      attributes: { eventType: "OBJECT_FINALIZE", bucketId: "assets-prod", objectId: "in/file.csv" },
    };
    const first = materialisePubSubMessage("gcs-bridge-1", msg, ACTOR);
    expect(first.materialised).toBe(true);
    expect(first.triggerPayload.event).toBe("OBJECT_FINALIZE");
    expect(first.auditRow.op).toBe("object_finalized");

    const dup = materialisePubSubMessage("gcs-bridge-1", msg, ACTOR);
    expect(dup.materialised).toBe(false);
    expect(dup.auditRow.outcome_kind).toBe("skipped");
  });
  test("delete + archive event ops", () => {
    install(baseConfig());
    const del = materialisePubSubMessage("gcs-bridge-1", {
      messageId: "m-2", attributes: { eventType: "OBJECT_DELETE", bucketId: "b", objectId: "o" },
    }, ACTOR);
    expect(del.auditRow.op).toBe("object_deleted");
    const arc = materialisePubSubMessage("gcs-bridge-1", {
      messageId: "m-3", attributes: { eventType: "OBJECT_ARCHIVE", bucketId: "b", objectId: "o2" },
    }, ACTOR);
    expect(arc.auditRow.op).toBe("object_archived");
  });
});

describe("signed-url / resumable / lifecycle descriptors", () => {
  test("V4 signed URL descriptor", () => {
    const c = baseConfig() as GcsConnectionConfig;
    validateGcsConfig(c);
    const d = buildSignedUrlRequest(c, { bucket: "assets-prod", name: "r.csv", method: "GET" });
    expect(d.canonicalResource).toBe("/assets-prod/r.csv");
    expect(d.httpMethod).toBe("GET");
    expect(d.expirySeconds).toBe(3600);
    expect(d.signingAlgorithm).toBe("GOOG4-RSA-SHA256");
  });
  test("signed URL rejects out-of-bounds TTL + missing name", () => {
    const c = baseConfig() as GcsConnectionConfig;
    validateGcsConfig(c);
    expect(() => buildSignedUrlRequest(c, { bucket: "b", name: "o", method: "GET", ttlSeconds: SIGNED_URL_MAX_TTL_SECONDS + 1 })).toThrow();
    expect(() => buildSignedUrlRequest(c, { bucket: "b", name: "", method: "GET" })).toThrow();
  });
  test("resumable upload init path", () => {
    const init = buildResumableUploadInit("assets-prod", "big file.bin", "application/octet-stream");
    expect(init.initPath).toContain("uploadType=resumable");
    expect(init.initPath).toContain("big%20file.bin");
  });
  test("lifecycle rule set validation", () => {
    const rules = buildLifecycleRuleSet([{ action: "Delete", condition: { age: 365 } }]);
    expect(rules.length).toBe(1);
    expect(() => buildLifecycleRuleSet([])).toThrow();
    expect(() => buildLifecycleRuleSet([{ action: "Delete", condition: {} }])).toThrow();
    expect(() => buildLifecycleRuleSet([{ action: "SetStorageClass", condition: { age: 30 } }])).toThrow();
  });
});

describe("manifest contract", () => {
  test("identity + canonical fields", () => {
    expect(manifest.slug).toBe("google-cloud-storage-bridge");
    expect(manifest.version).toBe("1.0.3");
    expect(manifest.manifest_version).toBe(1);
    expect(manifest.static_files).toBeUndefined(); // surface-only: ships the canonical empty bundle, so no static_files
    // No extension code: a platform driver runs this bridge; direction is the surface, the kind is the vendor.
    expect(manifest.surfaces.runtime_api).toBeNull();
    expect(manifest.surfaces.analytics_write).toEqual({ target: "install-bound", source_vendor: "gcs" });
    expect(manifest.surfaces.analytics_read).toEqual({ target: "install-bound", sink_vendor: "gcs" });
  });
  test("free → no pricing; no storage surface/delegate; egress from the operator binding; pull model = no webhooks/webhookIngress", () => {
    expect(manifest.pricing).toBeUndefined();
    expect((manifest.surfaces as Record<string, unknown>)["storage"]).toBeUndefined();
    expect(manifest.permissions.find((p) => (p.domain as string) === "storage")).toBeUndefined();
    const egress = manifest.permissions.find((p) => p.domain === "egress");
    expect(egress?.action).toBe("fetch");
    expect(egress?.qualifier).toBe("@binding"); // a fixed Google host would reach any bucket, including a non-customer one
    expect(manifest.permissions.find((p) => p.domain === "webhooks")).toBeUndefined();
    expect(manifest.webhookIngress).toBeUndefined();
  });
  test("data-bridge category + 4 boolean feature flags", () => {
    expect(manifest.attribution?.function_category).toBe("data-bridge");
    expect(manifest.feature_flags?.length).toBe(4);
    expect(manifest.feature_flags?.every((f) => typeof f.default === "boolean")).toBe(true);
  });
});

describe("migrations", () => {
  test("emits canonical bridge-state DDL", () => {
    expect(getCanonicalBridgeStateDdlUp().length).toBeGreaterThan(0);
    expect(getCanonicalBridgeStateDdlDown().length).toBeGreaterThan(0);
    expect(ALL_BRIDGE_TABLES.length).toBe(5);
  });
});
