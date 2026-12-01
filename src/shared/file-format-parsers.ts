// Copy of @k9o-ext/bridge-shared 1.2.3 at b7f579e (one source). Do not edit here.
/**
 * file-format-parsers — pluggable file-format parsers for S3 bulk-load mode.
 *
 * Used by the unified k9o-s3-bridge
 * (mode-dispatcher), which consumes bulk-load files in multiple
 * formats. This module supplies a uniform parser interface + concrete
 * implementations for the text formats (CSV / JSON / NDJSON). Binary formats
 * (Parquet, Avro) are declared at the interface level + stubbed for vendor-
 * side implementation (binary parsers need vendor-native libraries).
 *
 * Format detection by file extension OR magic-byte signature.
 */

export type FileFormat = "csv" | "json" | "ndjson" | "parquet" | "avro";

/** Common row shape returned by all parsers: array of field→value records. */
export type ParsedRow = Record<string, unknown>;

/** Parser options across all formats — keep small + format-relevant only. */
export type ParseOptions = {
  /** CSV: row-1 is header (default true); JSON: ignored; NDJSON: ignored. */
  hasHeader?: boolean;
  /** CSV: delimiter character (default ","). */
  delimiter?: string;
  /** CSV: quote character (default '"'). */
  quote?: string;
  /** Maximum rows to parse (defensive limit; undefined = all). */
  maxRows?: number;
};

/** Parser result. */
export type ParseResult = {
  rows: ParsedRow[];
  /** Header columns (CSV with hasHeader, or JSON object-array first-row keys). */
  columns: string[];
  /** True if parsing stopped early due to maxRows. */
  truncated: boolean;
};

/**
 * detectFormat — infer file format from filename extension OR content magic bytes.
 *
 * Extension-first (lowercase; trailing dot handled); fallback to content
 * sniffing on first 16 bytes. Returns null when undetectable.
 */
export function detectFormat(filename: string, contentSample?: string): FileFormat | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  switch (ext) {
    case "csv":
    case "tsv":  // tab-separated → CSV with tab delimiter
      return "csv";
    case "json":
      return "json";
    case "ndjson":
    case "jsonl":
      return "ndjson";
    case "parquet":
      return "parquet";
    case "avro":
      return "avro";
  }
  // Magic-byte sniffing on content sample
  if (contentSample) {
    const trimmed = contentSample.trimStart();
    if (trimmed.startsWith("PAR1")) return "parquet";
    if (trimmed.startsWith("Obj\x01")) return "avro";
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      // JSON or NDJSON — distinguish by presence of newline within first 1KB
      const nlIdx = trimmed.indexOf("\n");
      const closeIdx = trimmed.indexOf("}");
      if (nlIdx > 0 && nlIdx < 1024 && closeIdx > 0 && closeIdx < nlIdx) {
        return "ndjson";
      }
      return "json";
    }
  }
  return null;
}

/**
 * parseCsv — RFC 4180 minimal CSV parser.
 *
 * Handles: comma-separated, double-quote escaping (doubled "" for embedded
 * quotes), \r\n + \n row separators, optional header row. Does NOT handle:
 * embedded newlines within quoted fields (rare in practice; vendor side can
 * pre-process if needed).
 */
export function parseCsv(content: string, opts: ParseOptions = {}): ParseResult {
  const delim = opts.delimiter ?? ",";
  const quote = opts.quote ?? '"';
  const hasHeader = opts.hasHeader ?? true;
  const maxRows = opts.maxRows;

  const lines = content.replace(/\r\n/g, "\n").split("\n").filter(l => l.length > 0);
  if (lines.length === 0) return { rows: [], columns: [], truncated: false };

  const parseLine = (line: string): string[] => {
    const fields: string[] = [];
    let current = "";
    let inQuote = false;
    let i = 0;
    while (i < line.length) {
      const ch = line[i] ?? "";
      if (inQuote) {
        if (ch === quote) {
          if (line[i + 1] === quote) {
            current += quote;
            i += 2;
            continue;
          }
          inQuote = false;
          i++;
          continue;
        }
        current += ch;
        i++;
      } else {
        if (ch === quote && current.length === 0) {
          inQuote = true;
          i++;
          continue;
        }
        if (ch === delim) {
          fields.push(current);
          current = "";
          i++;
          continue;
        }
        current += ch;
        i++;
      }
    }
    fields.push(current);
    return fields;
  };

  let columns: string[];
  let dataStart: number;
  if (hasHeader) {
    columns = parseLine(lines[0] ?? "");
    dataStart = 1;
  } else {
    const firstFieldCount = parseLine(lines[0] ?? "").length;
    columns = Array.from({ length: firstFieldCount }, (_, i) => `col_${i + 1}`);
    dataStart = 0;
  }

  const rows: ParsedRow[] = [];
  let truncated = false;
  for (let i = dataStart; i < lines.length; i++) {
    if (maxRows !== undefined && rows.length >= maxRows) {
      truncated = true;
      break;
    }
    const fields = parseLine(lines[i] ?? "");
    const row: ParsedRow = {};
    for (let j = 0; j < columns.length; j++) {
      row[columns[j] ?? `col_${j + 1}`] = fields[j] ?? null;
    }
    rows.push(row);
  }
  return { rows, columns, truncated };
}

/**
 * parseJson — JSON-array-of-objects parser.
 *
 * Expects top-level array of objects. If top-level is a single object, wraps in
 * a 1-row array. Columns derived from union of first-row keys.
 */
export function parseJson(content: string, opts: ParseOptions = {}): ParseResult {
  const maxRows = opts.maxRows;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (e) {
    throw new Error(`parseJson: invalid JSON (${(e as Error).message})`);
  }
  let arr: unknown[];
  if (Array.isArray(parsed)) {
    arr = parsed;
  } else if (parsed && typeof parsed === "object") {
    arr = [parsed];
  } else {
    throw new Error(`parseJson: top-level must be array or object, got ${typeof parsed}`);
  }

  const rows: ParsedRow[] = [];
  let truncated = false;
  for (const item of arr) {
    if (maxRows !== undefined && rows.length >= maxRows) {
      truncated = true;
      break;
    }
    if (item && typeof item === "object" && !Array.isArray(item)) {
      rows.push(item as ParsedRow);
    } else {
      throw new Error(`parseJson: array element must be object, got ${typeof item}`);
    }
  }
  const columns = rows.length > 0 ? Object.keys(rows[0] ?? {}) : [];
  return { rows, columns, truncated };
}

/**
 * parseNdjson — newline-delimited JSON parser.
 *
 * Each line is an independent JSON object. Blank lines skipped. Trailing
 * newline tolerated.
 */
export function parseNdjson(content: string, opts: ParseOptions = {}): ParseResult {
  const maxRows = opts.maxRows;
  const lines = content.split("\n").filter(l => l.trim().length > 0);
  const rows: ParsedRow[] = [];
  let truncated = false;
  for (let i = 0; i < lines.length; i++) {
    if (maxRows !== undefined && rows.length >= maxRows) {
      truncated = true;
      break;
    }
    const line = lines[i] ?? "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (e) {
      throw new Error(`parseNdjson: line ${i + 1} invalid JSON (${(e as Error).message})`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`parseNdjson: line ${i + 1} must be a JSON object`);
    }
    rows.push(parsed as ParsedRow);
  }
  const columns = rows.length > 0 ? Object.keys(rows[0] ?? {}) : [];
  return { rows, columns, truncated };
}

/**
 * parseParquet — binary Parquet parser (stub at v1.0.0).
 *
 * Parquet is a columnar binary format requiring a vendor-native library
 * (parquetjs-lite for Node, arrow-rs WASM, etc.). The shared module declares
 * the interface; vendor Bridges that need Parquet must supply their own
 * implementation. Throws at v1.0.0.
 */
export function parseParquet(_content: Uint8Array, _opts: ParseOptions = {}): ParseResult {
  throw new Error("parseParquet: binary Parquet parsing not implemented at @k9o-ext/bridge-shared v1.0.0; vendor must supply implementation");
}

/**
 * parseAvro — binary Avro parser (stub at v1.0.0).
 *
 * Avro is a binary format with embedded schema. Similar to Parquet, vendor
 * Bridges that need Avro supply their own implementation. Throws at v1.0.0.
 */
export function parseAvro(_content: Uint8Array, _opts: ParseOptions = {}): ParseResult {
  throw new Error("parseAvro: binary Avro parsing not implemented at @k9o-ext/bridge-shared v1.0.0; vendor must supply implementation");
}

/**
 * parseByFormat — dispatch to the appropriate parser by FileFormat.
 *
 * Text formats accept string content; binary formats require Uint8Array.
 * Throws on format mismatch (e.g. passing string to parquet dispatcher).
 */
export function parseByFormat(
  format: FileFormat,
  content: string | Uint8Array,
  opts: ParseOptions = {},
): ParseResult {
  switch (format) {
    case "csv":
      if (typeof content !== "string") throw new Error("parseByFormat: csv requires string content");
      return parseCsv(content, opts);
    case "json":
      if (typeof content !== "string") throw new Error("parseByFormat: json requires string content");
      return parseJson(content, opts);
    case "ndjson":
      if (typeof content !== "string") throw new Error("parseByFormat: ndjson requires string content");
      return parseNdjson(content, opts);
    case "parquet":
      if (typeof content === "string") throw new Error("parseByFormat: parquet requires Uint8Array content");
      return parseParquet(content, opts);
    case "avro":
      if (typeof content === "string") throw new Error("parseByFormat: avro requires Uint8Array content");
      return parseAvro(content, opts);
    default: {
      const _exhaustive: never = format;
      void _exhaustive;
      throw new Error(`parseByFormat: unknown format`);
    }
  }
}
