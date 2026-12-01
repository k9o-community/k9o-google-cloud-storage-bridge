import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";

// The public text states only what this release does: it declares two analytics surfaces and requests the matching grants.
// These phrases came from the earlier listing and described behaviour the release does not have.
const REMOVED_CLAIMS = [
  "Storage Write API", "_CHANGE_TYPE", "Pub/Sub", "STREAM + TASK", "CHANGE_TRACKING", "write-back", "conflict",
  "Maker-Checker", "audit-ledger", "identity-aware", "bidirectional", "cdc", "sync", "crud", "signed", "resumable",
  "Kibo", "versioning", "lifecycle polic", "mode-dispatcher", "Pathmaker", "Anchor-class", "Trailblazer", "Pattern I",
  "PO-authored", "placeholder", "broadcast",
];

function publicText(): string {
  const m = manifest as unknown as { description?: string; listing?: Record<string, unknown> };
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { description?: string };
  return [m.description, JSON.stringify(m.listing), pkg.description].join("\n").toLowerCase();
}

describe("listing text matches the surface-only release", () => {
  test("none of the removed claims appear", () => {
    const text = publicText();
    for (const w of REMOVED_CLAIMS) expect({ w, found: text.includes(w.toLowerCase()) }).toEqual({ w, found: false });
  });
  test("the tagline is at most 64 characters", () => {
    const t = (manifest as unknown as { listing: { tagline: string } }).listing.tagline;
    expect(t.length).toBeGreaterThan(0);
    expect(t.length).toBeLessThanOrEqual(64);
  });
});
