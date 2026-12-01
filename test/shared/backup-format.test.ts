import { describe, expect, test } from "bun:test";
import {
  encodeBackupSnapshot,
  decodeBackupSnapshot,
  computeIntegrityHash,
  BACKUP_FORMAT_TAG,
  type BackupHeader,
} from "../../src/shared/backup-format.ts";

const headerFields: Omit<BackupHeader, "format"> = {
  createdAtMs: 1700000000000,
  sourceVendor: "postgres",
  sourceFqn: "public.users",
  collectionSlug: "users",
  rowCount: 2,
  schemaHash: "abc123",
};

const rows = [
  { id: 1, name: "Alice", email: "alice@example.com" },
  { id: 2, name: "Bob", email: "bob@example.com" },
];

describe("encodeBackupSnapshot", () => {
  test("emits magic + header + body + footer in order", () => {
    const encoded = encodeBackupSnapshot(headerFields, rows);
    const lines = encoded.split("\n");
    expect(lines[0]).toBe(BACKUP_FORMAT_TAG);
    const hdr = JSON.parse(lines[1] ?? "");
    expect(hdr.format).toBe(BACKUP_FORMAT_TAG);
    expect(hdr.rowCount).toBe(2);
    expect(hdr.sourceVendor).toBe("postgres");
    expect(JSON.parse(lines[2] ?? "")).toEqual(rows[0]);
    expect(JSON.parse(lines[3] ?? "")).toEqual(rows[1]);
    const footer = JSON.parse(lines[4] ?? "");
    expect(typeof footer.integrityHash).toBe("string");
    expect(footer.integrityHash.length).toBe(16);
  });

  test("rejects row count mismatch", () => {
    expect(() => encodeBackupSnapshot({ ...headerFields, rowCount: 99 }, rows)).toThrow(/rowCount/);
  });

  test("rejects missing required header fields", () => {
    expect(() => encodeBackupSnapshot({ ...headerFields, sourceVendor: "" }, rows)).toThrow(/missing required/);
  });
});

describe("decodeBackupSnapshot", () => {
  test("round-trip with integrity valid", () => {
    const encoded = encodeBackupSnapshot(headerFields, rows);
    const decoded = decodeBackupSnapshot(encoded);
    expect(decoded.header.sourceVendor).toBe("postgres");
    expect(decoded.header.rowCount).toBe(2);
    expect(decoded.rows.length).toBe(2);
    expect(decoded.rows[0]).toEqual(rows[0]);
    expect(decoded.integrityValid).toBe(true);
  });

  test("detects tampered body (integrityValid=false)", () => {
    const encoded = encodeBackupSnapshot(headerFields, rows);
    // Tamper with one body line — change Alice's email
    const tampered = encoded.replace("alice@example.com", "evil@example.com");
    const decoded = decodeBackupSnapshot(tampered);
    expect(decoded.integrityValid).toBe(false);
    // Row count + decode itself still works
    expect(decoded.rows.length).toBe(2);
  });

  test("rejects magic mismatch", () => {
    expect(() => decodeBackupSnapshot("not-a-snapshot\nfoo\nbar")).toThrow(/magic mismatch/);
  });

  test("rejects empty / too short", () => {
    expect(() => decodeBackupSnapshot("")).toThrow(/empty/);
    expect(() => decodeBackupSnapshot("only-one-line")).toThrow(/too few lines/);
  });

  test("rejects row count header mismatch", () => {
    const encoded = encodeBackupSnapshot(headerFields, rows);
    // Strip a row line — body has 1, header says 2
    const lines = encoded.split("\n");
    const stripped = [lines[0], lines[1], lines[2], lines[4]].join("\n");
    expect(() => decodeBackupSnapshot(stripped)).toThrow(/row count mismatch/);
  });
});

describe("computeIntegrityHash", () => {
  test("deterministic + 16-char hex", () => {
    const h1 = computeIntegrityHash("hello");
    const h2 = computeIntegrityHash("hello");
    expect(h1).toBe(h2);
    expect(h1.length).toBe(16);
    expect(/^[0-9a-f]{16}$/.test(h1)).toBe(true);
  });

  test("different inputs differ", () => {
    expect(computeIntegrityHash("a")).not.toBe(computeIntegrityHash("b"));
  });
});
