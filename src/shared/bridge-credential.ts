// Copy of @k9o-ext/bridge-shared 1.2.3 at b7f579e (one source). Do not edit here.
/**
 * bridge-credential — vendor-agnostic credential storage interface + redaction
 * helpers.
 *
 * Pattern I Bridges store vendor credentials (connection strings, OAuth
 * client secrets, service-account JSON keys, IAM key pairs) via the Kibo
 * encrypted-blob substrate (a per-credential-class enclave
 * and custody-mode BYOK/HYOK can replace this storage later).
 *
 * This module supplies:
 *   - the `BridgeCredentialStorage` interface (Bridges implement via Kibo)
 *   - identifier-shape validators (bridgeId / replication-slot / publication
 *     names — Postgres-style 63-char lowercase identifiers)
 *   - redaction helpers for safe audit-ledger emission (no plaintext secrets)
 *
 * Concrete encryption + persistence is per-Bridge (Bridges compose against the
 * gateway-side Kibo client; shared module is dependency-free).
 */

/**
 * BridgeCredentialStorage — abstract interface for per-Bridge credential
 * persistence.
 *
 * Implementations encrypt at-rest via Kibo (current) or per-Bridge enclave
 * (once available). All methods return promises; callers await.
 */
export interface BridgeCredentialStorage {
  /** Store a credential blob keyed by bridge id; replaces any existing blob. */
  store(bridgeId: string, plaintext: string): Promise<void>;
  /** Retrieve + decrypt a credential blob; throws if not found. */
  retrieve(bridgeId: string): Promise<string>;
  /** Delete a credential blob; idempotent. */
  remove(bridgeId: string): Promise<void>;
  /** Check existence without retrieving the plaintext. */
  exists(bridgeId: string): Promise<boolean>;
}

/**
 * validateBridgeIdentifier — generic 63-char-lowercase identifier rule.
 *
 * Most SQL vendors enforce 63-char identifier limits (Postgres, Oracle is
 * 30, MSSQL is 128; Postgres is the strictest practical floor we target).
 * Letters / digits / underscore / hyphen; must start with a letter.
 */
export function validateBridgeIdentifier(name: string, kind = "bridgeId"): void {
  if (!name) throw new Error(`${kind} is empty.`);
  if (name.length > 63) throw new Error(`${kind} exceeds 63-char identifier limit.`);
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) {
    throw new Error(`${kind} must be lowercase letters/digits/underscore/hyphen starting with a letter: got "${name}".`);
  }
}

/**
 * validateSqlIdentifier — strict SQL identifier (no hyphen; for replication
 * slot + publication names).
 */
export function validateSqlIdentifier(name: string, kind = "identifier"): void {
  if (!name) throw new Error(`${kind} is empty.`);
  if (name.length > 63) throw new Error(`${kind} exceeds 63-char identifier limit.`);
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    throw new Error(`${kind} must be lowercase letters/digits/underscore starting with a letter: got "${name}".`);
  }
}

/**
 * redactUrlCredential — strip password from a URI-form credential.
 *
 * Returns a redacted URL like `postgresql://user:****@host:5432/db?sslmode=require`.
 * Falls back to a generic message if the input is not URI-parseable.
 *
 * Applies to: postgresql://, postgres://, mysql://, mongodb://, redis://,
 * https://+basic-auth, etc.
 */
export function redactUrlCredential(s: string): string {
  if (!s) return "";
  try {
    const url = new URL(s);
    if (url.password) url.password = "****";
    return url.toString();
  } catch {
    return "(unparseable connection string)";
  }
}

/**
 * redactJsonCredential — return a copy of an object credential with the
 * named secret fields replaced by "****".
 *
 * Default secret-field list covers the most common keys across vendors:
 * password / secret / apiKey / token / privateKey / accessKey / secretAccessKey
 * / clientSecret. Bridges with vendor-specific fields supply their own list.
 */
const DEFAULT_SECRET_FIELDS: readonly string[] = [
  "password",
  "secret",
  "apiKey",
  "token",
  "privateKey",
  "accessKey",
  "secretAccessKey",
  "clientSecret",
  "auth_token",
  "api_key",
  "private_key",
];

export function redactJsonCredential(
  blob: Record<string, unknown>,
  secretFields: readonly string[] = DEFAULT_SECRET_FIELDS,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const lower = new Set(secretFields.map(f => f.toLowerCase()));
  for (const [k, v] of Object.entries(blob)) {
    if (lower.has(k.toLowerCase()) && typeof v === "string" && v.length > 0) {
      out[k] = "****";
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = redactJsonCredential(v as Record<string, unknown>, secretFields);
    } else {
      out[k] = v;
    }
  }
  return out;
}
