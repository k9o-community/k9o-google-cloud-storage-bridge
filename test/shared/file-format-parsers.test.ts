import { describe, expect, test } from "bun:test";
import {
  detectFormat,
  parseCsv,
  parseJson,
  parseNdjson,
  parseByFormat,
  parseParquet,
  parseAvro,
} from "../../src/shared/file-format-parsers.ts";

describe("detectFormat", () => {
  test("by extension", () => {
    expect(detectFormat("data.csv")).toBe("csv");
    expect(detectFormat("data.tsv")).toBe("csv");
    expect(detectFormat("data.json")).toBe("json");
    expect(detectFormat("data.ndjson")).toBe("ndjson");
    expect(detectFormat("data.jsonl")).toBe("ndjson");
    expect(detectFormat("data.parquet")).toBe("parquet");
    expect(detectFormat("data.avro")).toBe("avro");
  });

  test("by content magic-bytes (Parquet PAR1)", () => {
    expect(detectFormat("data.bin", "PAR1\x00\x00")).toBe("parquet");
  });

  test("distinguishes JSON vs NDJSON by inner newline", () => {
    expect(detectFormat("data.bin", '{"a":1}\n{"b":2}')).toBe("ndjson");
    expect(detectFormat("data.bin", '[{"a":1},{"b":2}]')).toBe("json");
  });

  test("returns null on undetectable", () => {
    expect(detectFormat("noext")).toBe(null);
    expect(detectFormat("data.unknown")).toBe(null);
  });
});

describe("parseCsv", () => {
  test("parses with header row", () => {
    const r = parseCsv("a,b,c\n1,2,3\n4,5,6");
    expect(r.columns).toEqual(["a", "b", "c"]);
    expect(r.rows.length).toBe(2);
    expect(r.rows[0]).toEqual({ a: "1", b: "2", c: "3" });
    expect(r.truncated).toBe(false);
  });

  test("handles quoted fields with embedded delimiter + escaped quote", () => {
    const r = parseCsv('a,b\n"hello, world","he said ""hi"""');
    expect(r.rows[0]).toEqual({ a: "hello, world", b: 'he said "hi"' });
  });

  test("hasHeader=false synthesises col_N names", () => {
    const r = parseCsv("1,2\n3,4", { hasHeader: false });
    expect(r.columns).toEqual(["col_1", "col_2"]);
    expect(r.rows[0]).toEqual({ col_1: "1", col_2: "2" });
  });

  test("maxRows truncates", () => {
    const r = parseCsv("a,b\n1,2\n3,4\n5,6", { maxRows: 2 });
    expect(r.rows.length).toBe(2);
    expect(r.truncated).toBe(true);
  });

  test("supports tab delimiter", () => {
    const r = parseCsv("a\tb\n1\t2", { delimiter: "\t" });
    expect(r.rows[0]).toEqual({ a: "1", b: "2" });
  });
});

describe("parseJson + parseNdjson", () => {
  test("parseJson handles array-of-objects + single object", () => {
    const r1 = parseJson('[{"a":1},{"a":2}]');
    expect(r1.rows.length).toBe(2);
    expect(r1.columns).toEqual(["a"]);
    const r2 = parseJson('{"x":42}');
    expect(r2.rows.length).toBe(1);
    expect(r2.rows[0]).toEqual({ x: 42 });
  });

  test("parseJson rejects non-object array elements", () => {
    expect(() => parseJson("[1,2,3]")).toThrow();
  });

  test("parseNdjson reads line-per-row", () => {
    const r = parseNdjson('{"a":1}\n{"a":2}\n{"a":3}');
    expect(r.rows.length).toBe(3);
  });

  test("parseNdjson skips blank lines + tolerates trailing newline", () => {
    const r = parseNdjson('{"a":1}\n\n{"a":2}\n');
    expect(r.rows.length).toBe(2);
  });

  test("parseNdjson reports line number on parse failure", () => {
    expect(() => parseNdjson('{"a":1}\nNOT JSON\n')).toThrow(/line 2/);
  });
});

describe("binary stubs", () => {
  test("parseParquet throws at v1.0.0", () => {
    expect(() => parseParquet(new Uint8Array([0x50, 0x41, 0x52, 0x31]))).toThrow(/not implemented/);
  });

  test("parseAvro throws at v1.0.0", () => {
    expect(() => parseAvro(new Uint8Array([0x4f, 0x62, 0x6a, 0x01]))).toThrow(/not implemented/);
  });
});

describe("parseByFormat dispatch", () => {
  test("dispatches text formats", () => {
    expect(parseByFormat("csv", "a,b\n1,2").rows.length).toBe(1);
    expect(parseByFormat("json", '[{"a":1}]').rows.length).toBe(1);
    expect(parseByFormat("ndjson", '{"a":1}').rows.length).toBe(1);
  });

  test("rejects type mismatch", () => {
    expect(() => parseByFormat("parquet", "string-not-bytes")).toThrow(/Uint8Array/);
    expect(() => parseByFormat("csv", new Uint8Array())).toThrow(/string/);
  });
});
