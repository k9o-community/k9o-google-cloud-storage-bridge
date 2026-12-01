// Copy of @k9o-ext/bridge-shared 1.2.3 at b7f579e (one source). Do not edit here.
/**
 * cdc-consumer — vendor-agnostic CDC consumer primitives.
 *
 * Pattern I Bridges all consume CDC streams (Postgres logical replication,
 * MySQL binlog, MongoDB change-streams, Oracle GoldenGate, MSSQL change-data-
 * capture, etc.). Each vendor has its own wire format + position cursor, but
 * the orchestration shape is uniform: receive a batch of envelopes, normalise
 * via mapping, advance the highest position seen.
 *
 * This module supplies the position abstraction + batch processing harness +
 * Postgres-LSN hex-pair parser (shared by Postgres + MSSQL log-sequence-number
 * forms). Per-vendor Bridges supply their own envelope shape + per-envelope
 * normalise callback.
 */

/**
 * Position — vendor-agnostic CDC cursor position.
 *
 * `kind` identifies the source format (one of "pg-lsn", "mysql-binlog",
 * "mongo-oplog-ts", "mssql-lsn", "opaque"). `raw` is the verbatim string from
 * the vendor (preserved for round-tripping). `numeric` is the BigInt ordering
 * value — guaranteed monotone within a single CDC stream.
 *
 * Positions of different `kind` are never compared; the caller is responsible
 * for ensuring a consistent kind across a comparison set.
 */
export type Position = {
  kind: string;
  raw: string;
  numeric: bigint;
};

/** Zero-position constant — sentinel for "no position yet observed". */
export const ZERO_POSITION: Position = Object.freeze({
  kind: "opaque",
  raw: "",
  numeric: 0n,
});

/**
 * parseLsnHexPair — convert a "X/Y" hex-pair (Postgres LSN form) to Position.
 *
 * Postgres logical-replication LSNs are 64-bit values represented as two hex
 * words separated by "/" (e.g. "16/B374D848"). MSSQL log-sequence-numbers
 * (LSNs in change-data-capture) use a similar 10-byte format that this parser
 * also accepts (high-32 / low-32 hex pair).
 *
 * Throws on malformed input; returns ZERO_POSITION for empty string.
 */
export function parseLsnHexPair(raw: string, kind = "pg-lsn"): Position {
  if (!raw) return { kind, raw: "", numeric: 0n };
  const parts = raw.split("/");
  if (parts.length !== 2) {
    throw new Error(`parseLsnHexPair: malformed "${raw}" (expected "X/Y" hex pair)`);
  }
  const hi = parts[0] ?? "0";
  const lo = parts[1] ?? "0";
  if (!/^[0-9a-fA-F]+$/.test(hi) || !/^[0-9a-fA-F]+$/.test(lo)) {
    throw new Error(`parseLsnHexPair: non-hex characters in "${raw}"`);
  }
  // Each word is 32 bits. A wider word would overlap the other word in the
  // packed value and break the ordering, so it is malformed.
  if (hi.length > 8 || lo.length > 8) {
    throw new Error(`parseLsnHexPair: word wider than 32 bits in "${raw}"`);
  }
  const numeric = (BigInt(`0x${hi}`) << 32n) | BigInt(`0x${lo}`);
  return { kind, raw, numeric };
}

/**
 * parseNumericPosition — convert a plain numeric string (MySQL binlog offset,
 * Mongo oplog timestamp seconds-with-counter) to Position.
 *
 * Accepts decimal (e.g. "1234567") + hex-prefixed ("0x12af"). Throws on
 * non-numeric input.
 */
export function parseNumericPosition(raw: string, kind = "opaque"): Position {
  if (!raw) return { kind, raw: "", numeric: 0n };
  // BigInt() alone also accepts surrounding whitespace and a leading minus
  // sign; neither is a valid position.
  if (!/^(?:[0-9]+|0[xX][0-9a-fA-F]+)$/.test(raw)) {
    throw new Error(`parseNumericPosition: not a valid number "${raw}"`);
  }
  return { kind, raw, numeric: BigInt(raw) };
}

/**
 * comparePositions — return -1 / 0 / +1 per the relative position order.
 *
 * Compares `numeric` only; `raw` and `kind` are ignored for ordering. Caller
 * must ensure positions are of compatible kind.
 */
export function comparePositions(a: Position, b: Position): -1 | 0 | 1 {
  if (a.numeric < b.numeric) return -1;
  if (a.numeric > b.numeric) return 1;
  return 0;
}

/**
 * compareLsnStrings — numeric order of two Postgres-form "X/Y" LSN strings.
 *
 * LSN strings are not zero-padded ("9/0" is lower than "16/0"), so comparing
 * them as text gives the wrong order. This parses both with parseLsnHexPair
 * (an empty string is the zero position) and compares the packed value.
 * Throws on a malformed LSN.
 */
export function compareLsnStrings(a: string, b: string): -1 | 0 | 1 {
  return comparePositions(parseLsnHexPair(a), parseLsnHexPair(b));
}

/**
 * highestLsn — the numerically highest LSN string in a list ("" if empty).
 * Throws on a malformed LSN.
 */
export function highestLsn(lsns: readonly string[]): string {
  let best = "";
  let bestPos = parseLsnHexPair("");
  for (const l of lsns) {
    const p = parseLsnHexPair(l);
    if (p.numeric > bestPos.numeric) {
      best = l;
      bestPos = p;
    }
  }
  return best;
}

/**
 * findHighestPosition — return the maximum position in a list (or ZERO_POSITION
 * if empty). Useful for cursor-advancement after processing a batch.
 */
export function findHighestPosition(positions: readonly Position[]): Position {
  let highest: Position = ZERO_POSITION;
  for (const p of positions) {
    if (p.numeric > highest.numeric) highest = p;
  }
  return highest;
}

/**
 * ConsumerTickResult — generic batch-processing outcome.
 *
 * `events` is the set of normalised events (caller's vendor-specific shape).
 * `advancedToPosition` is the highest position observed across the batch
 * (use to update the bridge_sync_state cursor). `txCount` is the count of
 * distinct transaction identifiers seen (when the vendor provides tx ids).
 */
export type ConsumerTickResult<TEvent> = {
  events: TEvent[];
  advancedToPosition: Position;
  txCount: number;
};

/**
 * processConsumerTick — vendor-agnostic batch processing harness.
 *
 * Each envelope contributes:
 *   - 0 or 1 normalised event (via the supplied `normalise` callback; null = skip)
 *   - 1 position observation (via `extractPosition`)
 *   - 0 or 1 transaction id (via `extractTxId`; returning null skips tx counting)
 *
 * After the batch, returns the highest position seen + tx count + events.
 * Errors thrown by `normalise` propagate; callers should wrap if resilience
 * is required.
 */
export function processConsumerTick<TEnvelope, TEvent>(
  envelopes: readonly TEnvelope[],
  normalise: (env: TEnvelope) => TEvent | null,
  extractPosition: (env: TEnvelope) => Position,
  extractTxId?: (env: TEnvelope) => number | string | null,
): ConsumerTickResult<TEvent> {
  const events: TEvent[] = [];
  let highest: Position = ZERO_POSITION;
  const txSet = new Set<number | string>();

  for (const env of envelopes) {
    const normalised = normalise(env);
    if (normalised !== null) events.push(normalised);

    const pos = extractPosition(env);
    if (pos.numeric > highest.numeric) highest = pos;

    if (extractTxId) {
      const txId = extractTxId(env);
      if (typeof txId === "number") {
        if (txId > 0) txSet.add(txId);
      } else if (typeof txId === "string" && txId !== "") {
        txSet.add(txId);
      }
    }
  }

  return {
    events,
    advancedToPosition: highest,
    txCount: txSet.size,
  };
}

/**
 * classifyDebeziumOp — narrow a raw op string from Debezium (Postgres + MySQL +
 * MongoDB connectors) to the typed CdcOp.
 *
 * Standard Debezium ops:
 *   - "c" create / insert
 *   - "u" update
 *   - "d" delete
 *   - "r" read (initial snapshot)
 *   - "t" truncate (Postgres only)
 *
 * Unknown ops fold to "unknown" — keep the consumer resilient to future
 * Debezium versions adding new op codes; the writer policy layer decides
 * whether to error or skip.
 */
export type CdcOp = "c" | "u" | "d" | "r" | "t" | "unknown";

export function classifyDebeziumOp(rawOp: string): CdcOp {
  const known: ReadonlySet<string> = new Set(["c", "u", "d", "r", "t"]);
  return known.has(rawOp) ? (rawOp as CdcOp) : "unknown";
}
