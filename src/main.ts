/**
 * k9o-google-cloud-storage-bridge — GCP-native object-store connector (orchestration tier).
 *
 * This is the orchestration layer: it validates config, dispatches modes, tracks position,
 * shapes canonical request descriptors (signed URLs, resumable uploads,
 * lifecycle rules), and materialises inbound Cloud Pub/Sub pull messages into
 * trigger payloads + audit rows. Actual byte I/O against the GCS JSON API
 * (OAuth2-token-authenticated; signed gateway-side with the platform-held
 * service-account key) is performed by the gateway driver — this module never
 * holds the private key nor performs network calls.
 *
 * GCS notifications are Cloud Pub/Sub PULL: a background tick polls the
 * pre-configured subscription; this module deduplicates by GCS-assigned
 * `messageId` and materialises OBJECT_FINALIZE / OBJECT_DELETE / OBJECT_ARCHIVE
 * events. No inbound webhook surface.
 */

import {
  type Position,
  parseByFormat, type FileFormat, type ParsedRow, type ParseResult, type ParseOptions,
  encodeBackupSnapshot, decodeBackupSnapshot, type BackupHeader, type BackupSnapshot,
  buildAuditLedgerRow, type AuditLedgerRow, type WriteOutcome,
} from "./shared/index.ts";
import {
  type GcsConnectionConfig, type Mode, SIGNED_URL_MAX_TTL_SECONDS,
  validateGcsConfig, redactServiceAccountJson,
} from "./auth.ts";

export type InstalledBridge = {
  config: GcsConnectionConfig;
  lastConfirmedPosition: Position;
  /** Pub/Sub at-least-once dedup set (GCS-assigned messageId). */
  seenMessageIds: Set<string>;
};

const installed = new Map<string, InstalledBridge>();

export function install(config: Partial<GcsConnectionConfig>): InstalledBridge {
  validateGcsConfig(config);
  const bridge: InstalledBridge = {
    config,
    lastConfirmedPosition: { kind: "gcs-object-offset", raw: "", numeric: 0n },
    seenMessageIds: new Set<string>(),
  };
  installed.set(config.bridgeId, bridge);
  return bridge;
}

export function uninstall(bridgeId: string): boolean {
  return installed.delete(bridgeId);
}

export function resetAll(): void {
  installed.clear();
}

export function getMode(bridgeId: string): Mode {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);
  return bridge.config.mode;
}

export function objectNameToPosition(objectName: string, rowOffset: number): Position {
  let h = 0n;
  const tail = objectName.slice(-16);
  for (let i = 0; i < tail.length; i++) {
    h = ((h << 5n) - h + BigInt(tail.charCodeAt(i))) & 0xFFFFFFFFn;
  }
  const numeric = (h << 32n) | BigInt(rowOffset);
  return { kind: "gcs-object-offset", raw: `${objectName}:${rowOffset}`, numeric };
}

// --- bulk_load + backup modes ------------------------------------------------

export type BulkLoadTickResult = {
  rows: ParsedRow[];
  columns: string[];
  truncated: boolean;
  position: Position;
  format: FileFormat;
};

export function runBulkLoadTick(
  bridgeId: string, objectName: string, content: string | Uint8Array, format: FileFormat,
  opts: ParseOptions = {},
): BulkLoadTickResult {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);
  if (bridge.config.mode !== "bulk_load") {
    throw new Error(`bridge "${bridgeId}" is in mode "${bridge.config.mode}"; expected "bulk_load"`);
  }
  const result: ParseResult = parseByFormat(format, content, opts);
  const position = objectNameToPosition(objectName, result.rows.length);
  if (position.numeric > bridge.lastConfirmedPosition.numeric) {
    bridge.lastConfirmedPosition = position;
  }
  return { rows: result.rows, columns: result.columns, truncated: result.truncated, position, format };
}

export type BackupTickResult = {
  encoded: string;
  objectName: string;
  byteSize: number;
  position: Position;
  outcome: WriteOutcome;
  auditRow: AuditLedgerRow;
};

export function runBackupTick(
  bridgeId: string, header: Omit<BackupHeader, "format">, rows: readonly Record<string, unknown>[],
  actor: { role: string; endUserId: string },
): BackupTickResult {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);
  if (bridge.config.mode !== "backup") {
    throw new Error(`bridge "${bridgeId}" is in mode "${bridge.config.mode}"; expected "backup"`);
  }
  const encoded = encodeBackupSnapshot(header, rows);
  const objectName = `${bridge.config.objectPrefix.replace(/\/$/, "")}/${header.collectionSlug}/snapshot-${header.createdAtMs}.k9o-backup-v1`;
  const position = objectNameToPosition(objectName, rows.length);
  if (position.numeric > bridge.lastConfirmedPosition.numeric) {
    bridge.lastConfirmedPosition = position;
  }
  const outcome: WriteOutcome = { kind: "built", statement: `GCS PUT ${objectName}` };
  const auditRow = buildAuditLedgerRow(
    bridgeId, header.sourceFqn, "backup", outcome, "stack_won",
    actor, { vendorPosition: position.raw, notes: `bytes=${encoded.length} rows=${rows.length}` },
  );
  return { encoded, objectName, byteSize: encoded.length, position, outcome, auditRow };
}

export function verifyBackup(
  bridgeId: string, objectName: string, encodedContent: string,
  actor: { role: string; endUserId: string },
): { snapshot: BackupSnapshot; auditRow: AuditLedgerRow } {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);
  const snapshot = decodeBackupSnapshot(encodedContent);
  // Nothing is written: a match is "verified", a mismatch stays "conflict_unresolved".
  // Neither carries rows_affected; the rows read are in `notes`.
  const outcome: WriteOutcome = snapshot.integrityValid
    ? { kind: "verified", reason: "integrity hash matched" }
    : { kind: "conflict_unresolved", reason: "integrity hash MISMATCH" };
  const auditRow = buildAuditLedgerRow(
    bridgeId, snapshot.header.sourceFqn, "verify", outcome,
    snapshot.integrityValid ? "stack_won" : "no_conflict",
    actor, { vendorPosition: objectName, notes: `rows=${snapshot.rows.length}` },
  );
  return { snapshot, auditRow };
}

// --- Cloud Pub/Sub pull bucket-event materialisation -------------------------

export type GcsEventType = "OBJECT_FINALIZE" | "OBJECT_DELETE" | "OBJECT_ARCHIVE";

export type PubSubMessage = {
  /** GCS-assigned message id (dedup key; at-least-once delivery). */
  messageId: string;
  attributes: {
    eventType: GcsEventType;
    bucketId: string;
    objectId: string;
    objectGeneration?: string;
  };
};

export type PubSubMaterialiseResult = {
  /** False when the message was a duplicate (already seen) — skip + ack. */
  materialised: boolean;
  eventType: GcsEventType;
  bucket: string;
  objectName: string;
  position: Position;
  triggerPayload: { event: GcsEventType; bucket: string; object: string };
  auditRow: AuditLedgerRow;
};

function gcsEventToOp(t: GcsEventType): string {
  switch (t) {
    case "OBJECT_FINALIZE": return "object_finalized";
    case "OBJECT_DELETE": return "object_deleted";
    case "OBJECT_ARCHIVE": return "object_archived";
  }
}

/**
 * materialisePubSubMessage — process one pulled Pub/Sub message. Deduplicates
 * by GCS `messageId` (Pub/Sub is at-least-once); a duplicate returns
 * `materialised:false` so the caller acks without re-firing the trigger.
 */
export function materialisePubSubMessage(
  bridgeId: string,
  msg: PubSubMessage,
  actor: { role: string; endUserId: string },
): PubSubMaterialiseResult {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);

  const duplicate = bridge.seenMessageIds.has(msg.messageId);
  if (!duplicate) bridge.seenMessageIds.add(msg.messageId);

  const { eventType, bucketId, objectId } = msg.attributes;
  const position = objectNameToPosition(objectId, 0);
  if (!duplicate && position.numeric > bridge.lastConfirmedPosition.numeric) {
    bridge.lastConfirmedPosition = position;
  }
  const outcome: WriteOutcome = {
    // A first delivery is consumed without a write: cdc_consumed, rows_affected 0; the message id is in `notes`.
    kind: duplicate ? "skipped" : "cdc_consumed",
    statement: `PUBSUB ${eventType} ${bucketId}/${objectId}`,
  };
  const auditRow = buildAuditLedgerRow(
    bridgeId, `${bucketId}/${objectId}`, gcsEventToOp(eventType), outcome, "no_conflict",
    actor, { vendorPosition: position.raw, notes: `messageId=${msg.messageId}${duplicate ? " (dup)" : ""}` },
  );
  return {
    materialised: !duplicate,
    eventType, bucket: bucketId, objectName: objectId, position,
    triggerPayload: { event: eventType, bucket: bucketId, object: objectId },
    auditRow,
  };
}

// --- V4 signed-URL request shaping (signing done gateway-side) ---------------

export type SignedUrlRequest = {
  bucket: string;
  name: string;
  method: "GET" | "PUT" | "DELETE" | "HEAD";
  ttlSeconds?: number;
  contentType?: string;
};

export type SignedUrlDescriptor = {
  /** `/<bucket>/<object>` canonical resource. */
  canonicalResource: string;
  httpMethod: string;
  expirySeconds: number;
  /** Signing algorithm GCS V4 mandates (gateway computes the signature). */
  signingAlgorithm: "GOOG4-RSA-SHA256";
};

/**
 * buildSignedUrlRequest — produce the canonical V4 signing descriptor. The
 * RSA-SHA256 signature over this descriptor uses the platform-held service
 * account private key and is computed gateway-side.
 */
export function buildSignedUrlRequest(
  config: GcsConnectionConfig,
  req: SignedUrlRequest,
): SignedUrlDescriptor {
  const ttl = req.ttlSeconds ?? config.signedUrlTtlSeconds;
  if (ttl <= 0 || ttl > SIGNED_URL_MAX_TTL_SECONDS) {
    throw new Error(`ttlSeconds must be 1..${SIGNED_URL_MAX_TTL_SECONDS}: got ${ttl}.`);
  }
  if (!req.bucket || !req.name) throw new Error("signed URL requires bucket + name.");
  return {
    canonicalResource: `/${req.bucket}/${req.name}`,
    httpMethod: req.method,
    expirySeconds: ttl,
    signingAlgorithm: "GOOG4-RSA-SHA256",
  };
}

// --- Resumable upload init descriptor ----------------------------------------

export type ResumableUploadInit = {
  /** `POST /upload/storage/v1/b/<bucket>/o?uploadType=resumable&name=<name>` */
  initPath: string;
  contentType: string;
};

export function buildResumableUploadInit(
  bucket: string, name: string, contentType: string,
): ResumableUploadInit {
  if (!bucket || !name) throw new Error("resumable upload requires bucket + name.");
  return {
    initPath: `/upload/storage/v1/b/${bucket}/o?uploadType=resumable&name=${encodeURIComponent(name)}`,
    contentType: contentType || "application/octet-stream",
  };
}

// --- Lifecycle rule shaping --------------------------------------------------

export type LifecycleRule = {
  action: "Delete" | "SetStorageClass";
  condition: { age?: number; numNewerVersions?: number };
  storageClass?: string;
};

/**
 * buildLifecycleRuleSet — validate + normalise a set of GCS lifecycle rules.
 * `SetStorageClass` requires a `storageClass`; conditions must be non-empty.
 */
export function buildLifecycleRuleSet(rules: readonly LifecycleRule[]): LifecycleRule[] {
  if (rules.length === 0) throw new Error("lifecycle rule set is empty.");
  return rules.map((r, i) => {
    const hasCondition =
      r.condition.age !== undefined || r.condition.numNewerVersions !== undefined;
    if (!hasCondition) {
      throw new Error(`lifecycle rule[${i}] has no condition (age or numNewerVersions required).`);
    }
    if (r.action === "SetStorageClass" && !r.storageClass) {
      throw new Error(`lifecycle rule[${i}] SetStorageClass requires storageClass.`);
    }
    return r;
  });
}

export { redactServiceAccountJson };
