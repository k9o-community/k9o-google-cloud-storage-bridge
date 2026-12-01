/**
 * k9o-google-cloud-storage-bridge — GCP Service Account auth + bucket config.
 *
 * Auth: a single mode — GCP Service Account JSON (private_key + client_email +
 * token_uri + project_id), held by the platform. The private key is used
 * gateway-side for (a) OAuth2 access-token derivation (JWT Bearer flow) and
 * (b) V4 signed-URL RSA-SHA256 signing — this module never holds the key; it
 * validates shape + redacts for logging.
 *
 * Mode dispatcher:
 *   - bulk_load: ingest objects from a bucket + parse via the shared parsers
 *   - backup: dump K9O collections to GCS in k9o-backup-v1 format
 *
 * Numeric / string runtime configuration (signed-URL TTL, Pub/Sub poll interval,
 * rate ceilings, cache TTL, default region) lives on the connection config
 * (set via the configure hook), not as manifest feature flags: a feature flag
 * default is boolean-only. Only boolean toggles are manifest feature flags
 * (see manifest.ts).
 */

import { validateBridgeIdentifier } from "./shared/index.ts";

export type Mode = "bulk_load" | "backup";

export type GcsConnectionConfig = {
  /** GCP project id. */
  projectId: string;
  /** Target GCS bucket name. */
  bucket: string;
  /** Object name prefix for bridge-controlled objects. */
  objectPrefix: string;
  /** Default bucket region; composes with project custody-mode jurisdiction. */
  defaultRegion: string;
  /** Mode dispatcher. */
  mode: Mode;
  /** Default signed-URL TTL in seconds (≤ 604800, GCS V4 limit). */
  signedUrlTtlSeconds: number;
  /** Pub/Sub pull subscription (pre-configured GCP-side; the extension polls). */
  pubsubSubscription?: string;
  /** Pub/Sub pull interval in seconds. */
  pubsubPollIntervalSeconds: number;
  /** Bridge identifier. */
  bridgeId: string;
};

/** GCS V4 signed-URL maximum TTL (7 days). */
export const SIGNED_URL_MAX_TTL_SECONDS = 604800;

/**
 * GCS bucket naming rules (conservative subset): 3-63 chars; lowercase letters
 * / digits / hyphen / underscore / dot; start + end alphanumeric; no "goog"
 * prefix; must not contain "google".
 */
export function validateBucketName(s: string): void {
  if (!s) throw new Error("bucket is empty.");
  if (s.length < 3 || s.length > 63) throw new Error(`bucket must be 3-63 chars: got ${s.length}.`);
  if (!/^[a-z0-9][a-z0-9._-]*[a-z0-9]$/.test(s)) {
    throw new Error(`bucket must be lowercase letters/digits/hyphen/underscore/dot, start+end alphanumeric: got "${s}".`);
  }
  if (s.startsWith("goog")) throw new Error(`bucket cannot start with "goog": got "${s}".`);
  if (s.includes("google")) throw new Error(`bucket cannot contain "google": got "${s}".`);
}

export function validateProjectId(s: string): void {
  if (!s) throw new Error("projectId is empty.");
  // GCP project ids: 6-30 chars, lowercase letters/digits/hyphen, start letter.
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(s)) {
    throw new Error(`projectId must be 6-30 chars, lowercase letters/digits/hyphen, start with a letter: got "${s}".`);
  }
}

export function validateRegion(s: string): void {
  if (!s) throw new Error("defaultRegion is empty.");
  if (!/^[a-z]+(-[a-z]+[0-9]+)?$/.test(s)) {
    throw new Error(`defaultRegion must be a GCP region token (e.g. us-central1, eu): got "${s}".`);
  }
}

export function validateObjectPrefix(s: string): void {
  if (s.length > 1024) throw new Error("objectPrefix exceeds 1024-char limit.");
  if (s && !/^[a-zA-Z0-9_/.-][a-zA-Z0-9_/.\-]*$/.test(s)) {
    throw new Error(`objectPrefix must be letters/digits/underscore/slash/dot/hyphen: got "${s}".`);
  }
}

export function validateGcsConfig(
  c: Partial<GcsConnectionConfig>,
): asserts c is GcsConnectionConfig {
  if (!c.bridgeId) throw new Error("bridgeId is required.");
  validateBridgeIdentifier(c.bridgeId, "bridgeId");
  validateProjectId(c.projectId ?? "");
  validateBucketName(c.bucket ?? "");
  validateObjectPrefix(c.objectPrefix ?? "");
  c.defaultRegion = c.defaultRegion ?? "us-central1";
  validateRegion(c.defaultRegion);
  c.mode = c.mode ?? "bulk_load";
  c.signedUrlTtlSeconds = c.signedUrlTtlSeconds ?? 3600;
  if (c.signedUrlTtlSeconds <= 0 || c.signedUrlTtlSeconds > SIGNED_URL_MAX_TTL_SECONDS) {
    throw new Error(`signedUrlTtlSeconds must be 1..${SIGNED_URL_MAX_TTL_SECONDS}: got ${c.signedUrlTtlSeconds}.`);
  }
  c.pubsubPollIntervalSeconds = c.pubsubPollIntervalSeconds ?? 60;
  if (c.pubsubPollIntervalSeconds <= 0) {
    throw new Error(`pubsubPollIntervalSeconds must be positive: got ${c.pubsubPollIntervalSeconds}.`);
  }
}

export type ServiceAccountJson = {
  private_key: string;
  client_email: string;
  token_uri: string;
  project_id: string;
};

/**
 * parseServiceAccountJson — validate the uploaded GCP Service Account JSON has
 * the fields the connector needs. Throws on malformed input;
 * `..._SERVICE_ACCOUNT_INVALID` maps to this at the runtime boundary.
 */
export function parseServiceAccountJson(raw: string): ServiceAccountJson {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new Error("service account JSON is not valid JSON.");
  }
  if (typeof obj !== "object" || obj === null) {
    throw new Error("service account JSON must be an object.");
  }
  const o = obj as Record<string, unknown>;
  for (const k of ["private_key", "client_email", "token_uri", "project_id"] as const) {
    if (typeof o[k] !== "string" || (o[k] as string).length === 0) {
      throw new Error(`service account JSON missing required field "${k}".`);
    }
  }
  return {
    private_key: o["private_key"] as string,
    client_email: o["client_email"] as string,
    token_uri: o["token_uri"] as string,
    project_id: o["project_id"] as string,
  };
}

/** redactServiceAccountJson — never log the private key . */
export function redactServiceAccountJson(
  blob: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...blob };
  for (const k of ["private_key", "privateKey", "private_key_id"]) {
    if (typeof out[k] === "string" && (out[k] as string).length > 0) out[k] = "****";
  }
  return out;
}
