import { describe, expect, test } from "bun:test";
import {
  parseLsnHexPair,
  parseNumericPosition,
  comparePositions,
  compareLsnStrings,
  highestLsn,
  findHighestPosition,
  processConsumerTick,
  classifyDebeziumOp,
  ZERO_POSITION,
  type Position,
} from "../../src/shared/cdc-consumer.ts";

describe("parseLsnHexPair", () => {
  test("parses valid Postgres LSN", () => {
    const pos = parseLsnHexPair("16/B374D848");
    expect(pos.kind).toBe("pg-lsn");
    expect(pos.raw).toBe("16/B374D848");
    expect(pos.numeric).toBe((0x16n << 32n) | 0xB374D848n);
  });

  test("returns ZERO_POSITION for empty input", () => {
    const pos = parseLsnHexPair("");
    expect(pos.numeric).toBe(0n);
    expect(pos.raw).toBe("");
  });

  test("throws on malformed input", () => {
    expect(() => parseLsnHexPair("not-an-lsn")).toThrow(/malformed/);
    expect(() => parseLsnHexPair("16/B374/Z848")).toThrow();
    expect(() => parseLsnHexPair("16/GHIJ")).toThrow(/non-hex/);
  });

  test("accepts custom kind", () => {
    const pos = parseLsnHexPair("0/A", "mssql-lsn");
    expect(pos.kind).toBe("mssql-lsn");
  });
});

describe("parseNumericPosition", () => {
  test("parses decimal and hex", () => {
    expect(parseNumericPosition("1234567").numeric).toBe(1234567n);
    expect(parseNumericPosition("0xff").numeric).toBe(255n);
  });

  test("throws on non-numeric", () => {
    expect(() => parseNumericPosition("abc")).toThrow();
  });

  test("empty returns ZERO_POSITION", () => {
    expect(parseNumericPosition("").numeric).toBe(0n);
  });
});

describe("comparePositions + findHighestPosition", () => {
  test("compares correctly", () => {
    const a: Position = { kind: "pg-lsn", raw: "0/A", numeric: 10n };
    const b: Position = { kind: "pg-lsn", raw: "0/B", numeric: 20n };
    expect(comparePositions(a, b)).toBe(-1);
    expect(comparePositions(b, a)).toBe(1);
    expect(comparePositions(a, a)).toBe(0);
  });

  test("findHighestPosition returns max", () => {
    const positions: Position[] = [
      { kind: "x", raw: "1", numeric: 5n },
      { kind: "x", raw: "2", numeric: 100n },
      { kind: "x", raw: "3", numeric: 50n },
    ];
    expect(findHighestPosition(positions).numeric).toBe(100n);
  });

  test("findHighestPosition empty returns ZERO_POSITION", () => {
    expect(findHighestPosition([])).toBe(ZERO_POSITION);
  });
});

describe("processConsumerTick", () => {
  type FakeEnv = { id: number; pos: Position; txId: number; skip?: boolean };

  test("normalises + advances cursor + counts tx", () => {
    const envs: FakeEnv[] = [
      { id: 1, pos: { kind: "x", raw: "10", numeric: 10n }, txId: 100 },
      { id: 2, pos: { kind: "x", raw: "20", numeric: 20n }, txId: 100 },
      { id: 3, pos: { kind: "x", raw: "30", numeric: 30n }, txId: 200 },
    ];
    const result = processConsumerTick(
      envs,
      (e) => ({ id: e.id }),
      (e) => e.pos,
      (e) => e.txId,
    );
    expect(result.events.length).toBe(3);
    expect(result.advancedToPosition.numeric).toBe(30n);
    expect(result.txCount).toBe(2);
  });

  test("normalise can skip via null", () => {
    const envs: FakeEnv[] = [
      { id: 1, pos: { kind: "x", raw: "10", numeric: 10n }, txId: 0, skip: true },
      { id: 2, pos: { kind: "x", raw: "20", numeric: 20n }, txId: 0 },
    ];
    const result = processConsumerTick(
      envs,
      (e) => e.skip ? null : { id: e.id },
      (e) => e.pos,
    );
    expect(result.events.length).toBe(1);
    expect(result.txCount).toBe(0);
    expect(result.advancedToPosition.numeric).toBe(20n);
  });
});

describe("classifyDebeziumOp", () => {
  test("known ops", () => {
    expect(classifyDebeziumOp("c")).toBe("c");
    expect(classifyDebeziumOp("u")).toBe("u");
    expect(classifyDebeziumOp("d")).toBe("d");
    expect(classifyDebeziumOp("r")).toBe("r");
    expect(classifyDebeziumOp("t")).toBe("t");
  });

  test("unknown op folds to unknown", () => {
    expect(classifyDebeziumOp("x")).toBe("unknown");
    expect(classifyDebeziumOp("")).toBe("unknown");
  });
});

describe("LSN string ordering", () => {
  test("compares numerically, not as text", () => {
    // "9/..." sorts after "16/..." as text.
    expect(compareLsnStrings("9/0", "16/0")).toBe(-1);
    expect(compareLsnStrings("16/0", "9/0")).toBe(1);
    expect(compareLsnStrings("A/FFFFFFFF", "B/0")).toBe(-1);
    expect(compareLsnStrings("16/b374d848", "16/B374D848")).toBe(0);
    expect(compareLsnStrings("", "0/1")).toBe(-1);
  });

  test("highestLsn picks the numeric maximum", () => {
    expect(highestLsn(["9/FFFFFFFF", "16/1", "10/ABC"])).toBe("16/1");
    expect(highestLsn([])).toBe("");
  });

  test("rejects malformed LSNs", () => {
    expect(() => compareLsnStrings("1/2/3", "0/0")).toThrow();
    expect(() => highestLsn(["0/1", "zz/1"])).toThrow();
  });

  test("rejects words wider than 32 bits instead of overlapping the other word", () => {
    // 1/0 and 0/100000000 would pack to the same value without the width check.
    expect(() => parseLsnHexPair("0/100000000")).toThrow(/32 bits/);
    expect(() => parseLsnHexPair("100000000/0")).toThrow(/32 bits/);
    expect(parseLsnHexPair("FFFFFFFF/FFFFFFFF").numeric).toBe(0xFFFFFFFFFFFFFFFFn);
  });
});

describe("parseNumericPosition — malformed input", () => {
  test("rejects negative, padded and fractional values", () => {
    expect(() => parseNumericPosition("-5")).toThrow();
    expect(() => parseNumericPosition(" 12 ")).toThrow();
    expect(() => parseNumericPosition("1.5")).toThrow();
    expect(() => parseNumericPosition("0x")).toThrow();
    expect(parseNumericPosition("0x1F").numeric).toBe(31n);
    expect(parseNumericPosition("42").numeric).toBe(42n);
  });
});

describe("processConsumerTick — transaction ids", () => {
  test("counts distinct string ids (hex XIDs) and ignores empty ones", () => {
    const envs = [
      { p: 1n, tx: "0A.01.00" },
      { p: 2n, tx: "0A.01.00" },
      { p: 3n, tx: "0B.02.00" },
      { p: 4n, tx: "" },
    ];
    const result = processConsumerTick(
      envs,
      (e) => e,
      (e) => ({ kind: "x", raw: String(e.p), numeric: e.p }),
      (e) => e.tx,
    );
    expect(result.txCount).toBe(2);
  });
});
