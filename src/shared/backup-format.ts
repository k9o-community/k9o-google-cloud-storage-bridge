// Copy of @k9o-ext/bridge-shared 1.2.3 at b7f579e (one source). Do not edit here.
/**
 * backup-format — Kilimanjaro backup snapshot format (encoder + decoder).
 *
 * Used by the unified k9o-s3-bridge, which
 * supports a "backup" mode where K9O collection contents are dumped to S3 in
 * a Kilimanjaro-defined snapshot format suitable for restore + audit + cold
 * storage.
 *
 * Format shape:
 *
 *   line 1            — magic header line "k9o-backup-v1"
 *   line 2            — header JSON: { createdAtMs, sourceVendor, sourceFqn,
 *                                       collectionSlug, rowCount, schemaHash }
 *   lines 3..N+2      — newline-delimited row JSON (NDJSON; N = rowCount)
 *   line N+3          — footer JSON: { integrityHash } (32-bit hex digest of
 *                                       all row bytes for tamper-detection)
 *
 * Streaming-friendly: encoder + decoder both operate on a single string but
 * the shape supports line-by-line processing if size demands it. Adequate
 * for backups up to ~100MB; very-large backups should chunk at vendor side.
 */

/** Format-version tag — bump on incompatible format changes. */
export const BACKUP_FORMAT_TAG = "k9o-backup-v1";

/**
 * BackupHeader — metadata describing the snapshot.
 */
export type BackupHeader = {
  /** Format version tag (read-only; set by encoder) */
  readonly format: string;
  /** Wall-clock millis at snapshot creation */
  createdAtMs: number;
  /** Source vendor identifier (e.g. "postgres", "mongodb", "snowflake") */
  sourceVendor: string;
  /** Vendor-side fully-qualified source name (table FQN, collection name) */
  sourceFqn: string;
  /** K9O collection slug the source maps to */
  collectionSlug: string;
  /** Row count in the snapshot body */
  rowCount: number;
  /** Hash of the schema snapshot at backup time (for restore-side compat checks) */
  schemaHash: string;
};

/**
 * BackupSnapshot — fully-decoded snapshot ready for restore or inspection.
 */
export type BackupSnapshot = {
  header: BackupHeader;
  rows: Record<string, unknown>[];
  /** True iff the integrity hash in the footer matched the recomputed body hash */
  integrityValid: boolean;
};

/**
 * encodeBackupSnapshot — produce the snapshot string from header + rows.
 *
 * Validates row-count consistency (header.rowCount must equal rows.length).
 * Computes integrityHash from the NDJSON body bytes.
 */
export function encodeBackupSnapshot(
  header: Omit<BackupHeader, "format">,
  rows: readonly Record<string, unknown>[],
): string {
  if (header.rowCount !== rows.length) {
    throw new Error(`encodeBackupSnapshot: header.rowCount (${header.rowCount}) != rows.length (${rows.length})`);
  }
  if (!header.sourceVendor || !header.sourceFqn || !header.collectionSlug) {
    throw new Error("encodeBackupSnapshot: header missing required fields (sourceVendor / sourceFqn / collectionSlug)");
  }

  const fullHeader: BackupHeader = { format: BACKUP_FORMAT_TAG, ...header };
  const rowLines = rows.map(r => JSON.stringify(r));
  const body = rowLines.join("\n");
  const integrityHash = computeIntegrityHash(body);
  const footer = JSON.stringify({ integrityHash });

  return [
    BACKUP_FORMAT_TAG,
    JSON.stringify(fullHeader),
    body,
    footer,
  ].filter(line => line.length > 0).join("\n");
}

/**
 * decodeBackupSnapshot — parse a snapshot string into header + rows + integrity flag.
 *
 * Throws on malformed input (missing magic, malformed header/footer JSON,
 * row count mismatch). Returns `integrityValid: false` when the recomputed
 * hash diverges from the footer hash (does NOT throw; caller decides whether
 * to reject the snapshot).
 */
export function decodeBackupSnapshot(content: string): BackupSnapshot {
  if (!content) throw new Error("decodeBackupSnapshot: empty input");
  const lines = content.split("\n");
  if (lines.length < 3) {
    throw new Error(`decodeBackupSnapshot: too few lines (got ${lines.length}, need >=3)`);
  }
  if (lines[0] !== BACKUP_FORMAT_TAG) {
    throw new Error(`decodeBackupSnapshot: magic mismatch (got "${lines[0]}", expected "${BACKUP_FORMAT_TAG}")`);
  }

  let header: BackupHeader;
  try {
    header = JSON.parse(lines[1] ?? "");
  } catch (e) {
    throw new Error(`decodeBackupSnapshot: header JSON parse failed (${(e as Error).message})`);
  }
  if (header.format !== BACKUP_FORMAT_TAG) {
    throw new Error(`decodeBackupSnapshot: header.format mismatch (got "${header.format}")`);
  }

  // Footer is the last non-empty line; rows are everything between.
  const lastIdx = lines.length - 1;
  let footerIdx = lastIdx;
  while (footerIdx > 1 && (lines[footerIdx] ?? "").length === 0) footerIdx--;
  if (footerIdx < 2) {
    throw new Error("decodeBackupSnapshot: missing footer");
  }
  let footer: { integrityHash: string };
  try {
    footer = JSON.parse(lines[footerIdx] ?? "");
  } catch (e) {
    throw new Error(`decodeBackupSnapshot: footer JSON parse failed (${(e as Error).message})`);
  }

  const rowLines = lines.slice(2, footerIdx);
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < rowLines.length; i++) {
    const line = rowLines[i] ?? "";
    if (line.length === 0) continue;  // tolerate blank
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (e) {
      throw new Error(`decodeBackupSnapshot: row ${i + 1} JSON parse failed (${(e as Error).message})`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`decodeBackupSnapshot: row ${i + 1} must be a JSON object`);
    }
    rows.push(parsed as Record<string, unknown>);
  }

  if (rows.length !== header.rowCount) {
    throw new Error(`decodeBackupSnapshot: row count mismatch (header=${header.rowCount}, body=${rows.length})`);
  }

  const recomputed = computeIntegrityHash(rowLines.filter(l => l.length > 0).join("\n"));
  const integrityValid = recomputed === footer.integrityHash;

  return { header, rows, integrityValid };
}

/**
 * computeIntegrityHash — 32-bit hex digest for body tamper-detection.
 *
 * Uses the same imul-based scheme as audit-emit.hashStatementSync — fast,
 * stable across JS runtimes, sufficient for accidental-corruption detection
 * (NOT cryptographically secure; the transparency-anchor SHA-256 layer
 * provides crypto-grade integrity at the platform level).
 */
export function computeIntegrityHash(s: string): string {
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
