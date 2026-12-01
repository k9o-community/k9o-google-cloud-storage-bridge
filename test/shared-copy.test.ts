import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HEADER = "// Copy of @k9o-ext/bridge-shared 1.2.3 at b7f579e (one source). Do not edit here.";
const DIR = join(import.meta.dir, "..", "src", "shared");
const files = readdirSync(DIR).filter((f) => f.endsWith(".ts"));

describe("src/shared copies", () => {
  test("directory holds copied modules", () => {
    expect(files.length).toBeGreaterThan(1);
  });

  for (const f of files.filter((n) => n !== "index.ts")) {
    test(`${f} starts with the copy header`, () => {
      const first = readFileSync(join(DIR, f), "utf8").split("\n")[0];
      expect(first).toBe(HEADER);
    });
  }

  test("nothing in src/shared imports the package", () => {
    for (const f of files) {
      const text = readFileSync(join(DIR, f), "utf8");
      expect(text).not.toMatch(/from\s+["']@k9o-ext\/bridge-shared["']/);
      expect(text).not.toMatch(/import\s*\(\s*["']@k9o-ext\/bridge-shared["']/);
    }
  });
});
