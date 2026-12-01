import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";

// A platform driver runs this bridge and the platform executor keeps the state, so the release
// is surface-only: it ships the canonical empty bundle, holds only the databridge grants for its two surfaces (and egress from the binding),
// declares no schema, and has no migrations to ship.
describe("surface-only bridge: permissions and schema", () => {
  const perms = manifest.permissions as ReadonlyArray<{ domain: string; action: string; qualifier?: unknown }>;
  test("no documents, collections, tables or webhooks grants", () => {
    expect(perms.filter((p) => ["documents", "collections", "tables", "webhooks", "kibo", "attributes"].includes(p.domain))).toEqual([]);
  });
  test("the databridge grants match the two surfaces", () => {
    expect(perms).toContainEqual({ domain: "databridge", action: "write_analytics", qualifier: "*" });
    expect(perms).toContainEqual({ domain: "databridge", action: "read_analytics", qualifier: "*" });
  });
  test("egress is exactly the operator binding, never a fixed host", () => {
    expect(perms.filter((p) => p.domain === "egress")).toEqual([{ domain: "egress", action: "fetch", qualifier: "@binding" }]);
  });
  test("both analytics surfaces are declared and the three code surfaces are null", () => {
    const surf = manifest.surfaces as unknown as Record<string, unknown>;
    expect(surf["analytics_write"]).toBeTruthy();
    expect(surf["analytics_read"]).toBeTruthy();
    for (const k of ["console", "runtime_api", "background_logic"]) expect(surf[k]).toBeNull();
  });
  test("no openapi.yaml: nothing is served", () => {
    expect(existsSync(join(import.meta.dir, "..", "openapi.yaml"))).toBe(false);
  });
  test("no schema block and no migrations directory", () => {
    expect((manifest as unknown as { schema?: unknown }).schema).toBeUndefined();
    expect(existsSync(join(import.meta.dir, "..", "migrations"))).toBe(false);
  });
});
