// Copy of @k9o-ext/bridge-shared 1.2.3 at b7f579e (one source). Do not edit here.
/**
 * migration-ddl — canonical K9O-stack-side bridge-state schema + DDL emitters.
 *
 * All 12 Pattern I Bridges store their state (connections + sync cursors +
 * schema mappings + conflict policies + audit ledger) in the same 5-table
 * K9O-stack-side schema. Previously each Bridge re-declared this DDL inline
 * (postgres-bridge at `migrations/20260517000001_init.up.sql`); this
 * module extracts the canonical shape so all Bridges share one source of
 * truth + each Bridge consumes via a `DdlEmitter` of its choice.
 *
 * Vendor-agnostic schema notes:
 *   - All field names use `vendor_*` prefix where vendor-side semantics apply
 *     (`vendor_table_fqn`, `vendor_position`, `vendor_ts_field`), matching
 *     the existing audit-emit + writer-conflict module field names.
 *   - Abstract column types `AbstractColumnType` decouple specs from
 *     vendor-side type representation; emitters map abstract → concrete.
 *   - K9O stack-side state defaults to Postgres for v1.1.0 (PostgresDdlEmitter
 *     exposed); future emitters (MssqlDdlEmitter, etc.) plug in at the
 *     DdlEmitter interface.
 *
 * Shared by all 12 Bridges, so one canonical shape serves the whole
 * consumption surface.
 */

/** Abstract column types — vendor-agnostic; emitter maps to concrete vendor SQL. */
export type AbstractColumnType =
  | "identifier"     // unique string id; PG TEXT, MSSQL NVARCHAR(255), Oracle VARCHAR2(255)
  | "text"           // free-form text; PG TEXT, MSSQL NVARCHAR(MAX), Oracle CLOB
  | "bigint"         // signed 64-bit int
  | "bigserial"      // auto-incrementing 64-bit; PG BIGSERIAL, MSSQL BIGINT IDENTITY
  | "integer"        // signed 32-bit int
  | "boolean"
  | "json"           // PG JSONB, MSSQL NVARCHAR(MAX) CHECK ISJSON, Oracle JSON, Mongo Object
  | "timestamp_ms"   // BIGINT representing unix ms (vendor-agnostic; avoids TIMESTAMP variance)
  | "timestamp_tz"   // PG TIMESTAMPTZ, MSSQL DATETIMEOFFSET, Oracle TIMESTAMP WITH TIME ZONE
  | "bytes";         // PG BYTEA, MSSQL VARBINARY, Oracle RAW

/** Column specification within a table. */
export type MigrationColumnSpec = {
  name: string;
  type: AbstractColumnType;
  nullable: boolean;
  /** Raw vendor-side literal default (emitter trusts; e.g. "''", "0", "false"). */
  defaultLiteral?: string;
  /** Sentinel: column defaults to current vendor-side wall-clock timestamp. */
  defaultNow?: boolean;
};

/** Index specification on a table. */
export type MigrationIndexSpec = {
  name: string;
  columns: readonly string[];
  /** Vendor-side partial-index WHERE clause (raw; emitter may skip if not supported). */
  whereClause?: string;
  /** Per-column direction ("ASC" default; "DESC" for sorted descending indexes). */
  columnDirectives?: Readonly<Record<string, "ASC" | "DESC">>;
};

/** CHECK constraint specification. */
export type MigrationCheckSpec = {
  name?: string;
  /** Raw vendor-side expression (emitter inlines). */
  expression: string;
};

/** Full table specification. */
export type MigrationTableSpec = {
  tableName: string;
  columns: MigrationColumnSpec[];
  primaryKey: readonly string[];
  indexes?: MigrationIndexSpec[];
  checks?: MigrationCheckSpec[];
};

/**
 * DdlEmitter — interface for vendor-side DDL generation.
 *
 * Implementations map abstract MigrationTableSpec to vendor-concrete CREATE
 * TABLE / DROP TABLE / CREATE INDEX / DROP INDEX statements.
 */
export interface DdlEmitter {
  emitCreateTable(spec: MigrationTableSpec): string;
  emitDropTable(tableName: string): string;
  emitCreateIndex(tableName: string, index: MigrationIndexSpec): string;
  emitDropIndex(indexName: string): string;
}

// ────────────────────────────────────────────────────────────────────────────
// CANONICAL 5-TABLE BRIDGE STATE SCHEMA
// ────────────────────────────────────────────────────────────────────────────

/** Registered Bridge connections (vendor-side credentials Kibo-encrypted at app layer). */
export const BRIDGE_CONNECTIONS_SPEC: MigrationTableSpec = {
  tableName: "bridge_connections",
  columns: [
    { name: "bridge_id", type: "identifier", nullable: false },
    { name: "redacted_credential", type: "text", nullable: false },
    { name: "vendor_kind", type: "identifier", nullable: false },
    { name: "installed_at", type: "timestamp_tz", nullable: false, defaultNow: true },
    { name: "last_health_check", type: "timestamp_tz", nullable: true },
  ],
  primaryKey: ["bridge_id"],
};

/** Per-mapping sync cursor + position checkpoint. */
export const BRIDGE_SYNC_STATE_SPEC: MigrationTableSpec = {
  tableName: "bridge_sync_state",
  columns: [
    { name: "bridge_id", type: "identifier", nullable: false },
    { name: "vendor_table_fqn", type: "identifier", nullable: false },
    { name: "collection_slug", type: "identifier", nullable: false },
    { name: "last_position", type: "text", nullable: false, defaultLiteral: "''" },
    { name: "last_confirmed_position", type: "text", nullable: false, defaultLiteral: "''" },
    { name: "last_commit_ts_ms", type: "bigint", nullable: false, defaultLiteral: "0" },
    { name: "events_consumed_total", type: "bigint", nullable: false, defaultLiteral: "0" },
    { name: "last_sync_started_at", type: "timestamp_tz", nullable: true },
    { name: "last_sync_completed_at", type: "timestamp_tz", nullable: true },
  ],
  primaryKey: ["bridge_id", "vendor_table_fqn"],
  indexes: [
    { name: "bridge_sync_state_by_collection", columns: ["bridge_id", "collection_slug"] },
  ],
};

/** Per-mapping schema mapping rules (Stack collection ↔ vendor table column shape). */
export const BRIDGE_SCHEMA_MAPPINGS_SPEC: MigrationTableSpec = {
  tableName: "bridge_schema_mappings",
  columns: [
    { name: "bridge_id", type: "identifier", nullable: false },
    { name: "vendor_table_fqn", type: "identifier", nullable: false },
    { name: "collection_slug", type: "identifier", nullable: false },
    { name: "primary_key", type: "json", nullable: false },
    { name: "columns", type: "json", nullable: false },
    { name: "schema_version", type: "integer", nullable: false, defaultLiteral: "1" },
    { name: "created_at", type: "timestamp_tz", nullable: false, defaultNow: true },
    { name: "updated_at", type: "timestamp_tz", nullable: false, defaultNow: true },
  ],
  primaryKey: ["bridge_id", "vendor_table_fqn"],
  indexes: [
    { name: "bridge_schema_mappings_by_collection", columns: ["bridge_id", "collection_slug"] },
  ],
};

/** Per-mapping conflict-resolution policy (one of 3 strategies + tuning). */
export const BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC: MigrationTableSpec = {
  tableName: "bridge_conflict_resolution_policies",
  columns: [
    { name: "bridge_id", type: "identifier", nullable: false },
    { name: "vendor_table_fqn", type: "identifier", nullable: false },
    { name: "strategy", type: "identifier", nullable: false },
    { name: "stack_ts_field", type: "identifier", nullable: true },
    { name: "vendor_ts_field", type: "identifier", nullable: true },
    { name: "merge_rules", type: "json", nullable: true },
    { name: "created_at", type: "timestamp_tz", nullable: false, defaultNow: true },
    { name: "updated_at", type: "timestamp_tz", nullable: false, defaultNow: true },
  ],
  primaryKey: ["bridge_id", "vendor_table_fqn"],
  checks: [
    {
      name: "bridge_conflict_resolution_policies_strategy_check",
      expression: "strategy IN ('last_write_wins', 'vector_clock', 'explicit_merge')",
    },
  ],
};

/** Append-only audit ledger (every CDC consumption + write-back attempt). */
export const BRIDGE_AUDIT_LEDGER_SPEC: MigrationTableSpec = {
  tableName: "bridge_audit_ledger",
  columns: [
    { name: "ledger_id", type: "bigserial", nullable: false },
    { name: "bridge_id", type: "identifier", nullable: false },
    { name: "vendor_table_fqn", type: "identifier", nullable: false },
    { name: "op", type: "identifier", nullable: false },
    { name: "outcome_kind", type: "identifier", nullable: false },
    { name: "resolution", type: "identifier", nullable: false, defaultLiteral: "'no_conflict'" },
    { name: "rows_affected", type: "integer", nullable: false, defaultLiteral: "0" },
    { name: "statement_hash", type: "identifier", nullable: false, defaultLiteral: "''" },
    { name: "actor_role", type: "identifier", nullable: false },
    { name: "end_user_id", type: "identifier", nullable: false, defaultLiteral: "''" },
    { name: "vendor_position", type: "text", nullable: false, defaultLiteral: "''" },
    { name: "notes", type: "text", nullable: false, defaultLiteral: "''" },
    { name: "chain_hash", type: "identifier", nullable: false, defaultLiteral: "''" },
    { name: "occurred_at_ms", type: "bigint", nullable: false },
    { name: "recorded_at", type: "timestamp_tz", nullable: false, defaultNow: true },
  ],
  primaryKey: ["ledger_id"],
  indexes: [
    { name: "bridge_audit_ledger_by_bridge_recorded", columns: ["bridge_id", "recorded_at"], columnDirectives: { recorded_at: "DESC" } },
    { name: "bridge_audit_ledger_by_table_recorded", columns: ["vendor_table_fqn", "recorded_at"], columnDirectives: { recorded_at: "DESC" } },
    { name: "bridge_audit_ledger_by_outcome", columns: ["outcome_kind", "recorded_at"], columnDirectives: { recorded_at: "DESC" } },
    { name: "bridge_audit_ledger_by_end_user", columns: ["end_user_id", "recorded_at"], columnDirectives: { recorded_at: "DESC" }, whereClause: "end_user_id <> ''" },
  ],
};

/** Ordered list of all 5 canonical bridge-state tables (creation order respects FK potential). */
export const ALL_BRIDGE_TABLES: readonly MigrationTableSpec[] = [
  BRIDGE_CONNECTIONS_SPEC,
  BRIDGE_SYNC_STATE_SPEC,
  BRIDGE_SCHEMA_MAPPINGS_SPEC,
  BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC,
  BRIDGE_AUDIT_LEDGER_SPEC,
];

// ────────────────────────────────────────────────────────────────────────────
// EMITTERS
// ────────────────────────────────────────────────────────────────────────────

/**
 * PostgresDdlEmitter — emits PostgreSQL-compatible DDL.
 *
 * Default emitter for K9O-stack-side schema (which runs on Postgres). Used by
 * all 12 Bridges that store their state in the K9O Postgres instance.
 */
export class PostgresDdlEmitter implements DdlEmitter {
  emitCreateTable(spec: MigrationTableSpec): string {
    const colLines = spec.columns.map(c => `  ${c.name} ${this.mapType(c.type)} ${this.emitNullability(c.nullable)}${this.emitDefault(c)}`);
    const pkClause = `  PRIMARY KEY (${spec.primaryKey.join(", ")})`;
    const checkClauses = (spec.checks ?? []).map(chk => `  CHECK (${chk.expression})`);
    const allBody = [...colLines, pkClause, ...checkClauses].join(",\n");
    return `CREATE TABLE ${spec.tableName} (\n${allBody}\n);`;
  }

  emitDropTable(tableName: string): string {
    return `DROP TABLE IF EXISTS ${tableName};`;
  }

  emitCreateIndex(tableName: string, index: MigrationIndexSpec): string {
    const cols = index.columns
      .map(c => {
        const dir = index.columnDirectives?.[c];
        return dir ? `${c} ${dir}` : c;
      })
      .join(", ");
    const where = index.whereClause ? ` WHERE ${index.whereClause}` : "";
    return `CREATE INDEX ${index.name} ON ${tableName} (${cols})${where};`;
  }

  emitDropIndex(indexName: string): string {
    return `DROP INDEX IF EXISTS ${indexName};`;
  }

  private mapType(t: AbstractColumnType): string {
    switch (t) {
      case "identifier": return "TEXT";
      case "text": return "TEXT";
      case "bigint": return "BIGINT";
      case "bigserial": return "BIGSERIAL";
      case "integer": return "INTEGER";
      case "boolean": return "BOOLEAN";
      case "json": return "JSONB";
      case "timestamp_ms": return "BIGINT";
      case "timestamp_tz": return "TIMESTAMPTZ";
      case "bytes": return "BYTEA";
      default: {
        const _ex: never = t;
        void _ex;
        throw new Error(`unmapped AbstractColumnType`);
      }
    }
  }

  private emitNullability(nullable: boolean): string {
    return nullable ? "NULL" : "NOT NULL";
  }

  private emitDefault(c: MigrationColumnSpec): string {
    if (c.defaultNow) return " DEFAULT now()";
    if (c.defaultLiteral !== undefined) return ` DEFAULT ${c.defaultLiteral}`;
    return "";
  }
}

// ────────────────────────────────────────────────────────────────────────────
// HIGH-LEVEL EMISSION HELPERS
// ────────────────────────────────────────────────────────────────────────────

/**
 * emitAllBridgeTablesUp — emit complete CREATE-TABLE + CREATE-INDEX migration.
 *
 * Returns a single string containing CREATE TABLE statements for all 5 tables
 * followed by all CREATE INDEX statements. Suitable for execution as a single
 * migration script.
 */
export function emitAllBridgeTablesUp(emitter: DdlEmitter): string {
  const statements: string[] = [];
  for (const spec of ALL_BRIDGE_TABLES) {
    statements.push(emitter.emitCreateTable(spec));
    for (const idx of spec.indexes ?? []) {
      statements.push(emitter.emitCreateIndex(spec.tableName, idx));
    }
  }
  return statements.join("\n\n");
}

/**
 * emitAllBridgeTablesDown — emit complete reverse migration (DROP order).
 *
 * Drops in reverse creation order to handle FK potential. Indexes dropped
 * before tables.
 */
export function emitAllBridgeTablesDown(emitter: DdlEmitter): string {
  const statements: string[] = [];
  for (const spec of [...ALL_BRIDGE_TABLES].reverse()) {
    for (const idx of [...(spec.indexes ?? [])].reverse()) {
      statements.push(emitter.emitDropIndex(idx.name));
    }
    statements.push(emitter.emitDropTable(spec.tableName));
  }
  return statements.join("\n\n");
}
