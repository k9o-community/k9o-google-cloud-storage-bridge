import { describe, expect, test } from "bun:test";
import {
  validateBridgeIdentifier,
  validateSqlIdentifier,
  redactUrlCredential,
  redactJsonCredential,
} from "../../src/shared/bridge-credential.ts";

describe("validateBridgeIdentifier", () => {
  test("accepts well-formed names", () => {
    expect(() => validateBridgeIdentifier("postgres-prod-1")).not.toThrow();
    expect(() => validateBridgeIdentifier("a_bridge")).not.toThrow();
  });

  test("rejects empty / too long / wrong shape", () => {
    expect(() => validateBridgeIdentifier("")).toThrow(/empty/);
    expect(() => validateBridgeIdentifier("A".repeat(64))).toThrow(/63/);
    expect(() => validateBridgeIdentifier("1starts-with-digit")).toThrow();
    expect(() => validateBridgeIdentifier("Has Spaces")).toThrow();
  });
});

describe("validateSqlIdentifier (strict: no hyphen)", () => {
  test("accepts replication-slot-style", () => {
    expect(() => validateSqlIdentifier("k9o_proj_1_pub")).not.toThrow();
  });

  test("rejects hyphen", () => {
    expect(() => validateSqlIdentifier("has-hyphen")).toThrow();
  });
});

describe("redactUrlCredential", () => {
  test("masks password in postgres URL", () => {
    const r = redactUrlCredential("postgresql://user:secret@host:5432/db?sslmode=require");
    expect(r).not.toContain("secret");
    expect(r).toContain("****");
    expect(r).toContain("user");
    expect(r).toContain("host");
  });

  test("works for mongodb + mysql + redis URLs", () => {
    expect(redactUrlCredential("mongodb://u:p@h/db")).toContain("****");
    expect(redactUrlCredential("mysql://u:p@h/d")).toContain("****");
    expect(redactUrlCredential("redis://default:secret@h:6379")).toContain("****");
  });

  test("falls back on unparseable", () => {
    expect(redactUrlCredential("not-a-url")).toBe("(unparseable connection string)");
    expect(redactUrlCredential("")).toBe("");
  });
});

describe("redactJsonCredential", () => {
  test("masks default secret fields", () => {
    const r = redactJsonCredential({ username: "u", password: "p", apiKey: "k", token: "t" });
    expect(r.username).toBe("u");
    expect(r.password).toBe("****");
    expect(r.apiKey).toBe("****");
    expect(r.token).toBe("****");
  });

  test("recurses into nested objects", () => {
    const r = redactJsonCredential({
      conn: { host: "h", password: "p" },
      meta: { name: "x" },
    });
    expect((r.conn as Record<string, unknown>).host).toBe("h");
    expect((r.conn as Record<string, unknown>).password).toBe("****");
  });

  test("accepts custom secret-field list", () => {
    const r = redactJsonCredential({ password: "p", customSecret: "cs" }, ["customSecret"]);
    expect(r.password).toBe("p");
    expect(r.customSecret).toBe("****");
  });

  test("case-insensitive field match", () => {
    const r = redactJsonCredential({ PASSWORD: "p", Token: "t" });
    expect(r.PASSWORD).toBe("****");
    expect(r.Token).toBe("****");
  });
});
