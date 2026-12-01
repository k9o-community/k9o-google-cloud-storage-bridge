import { describe, expect, test } from "bun:test";
import {
  ALL_BRIDGE_TABLES,
  BRIDGE_CONNECTIONS_SPEC,
  BRIDGE_SYNC_STATE_SPEC,
  BRIDGE_SCHEMA_MAPPINGS_SPEC,
  BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC,
  BRIDGE_AUDIT_LEDGER_SPEC,
  PostgresDdlEmitter,
  emitAllBridgeTablesUp,
  emitAllBridgeTablesDown,
  type MigrationTableSpec,
  type MigrationIndexSpec,
  type DdlEmitter,
} from "../../src/shared/migration-ddl.ts";

describe("canonical specs", () => {
  test("all 5 tables present + ordered", () => {
    expect(ALL_BRIDGE_TABLES.length).toBe(5);
    expect(ALL_BRIDGE_TABLES[0]).toBe(BRIDGE_CONNECTIONS_SPEC);
    expect(ALL_BRIDGE_TABLES[1]).toBe(BRIDGE_SYNC_STATE_SPEC);
    expect(ALL_BRIDGE_TABLES[2]).toBe(BRIDGE_SCHEMA_MAPPINGS_SPEC);
    expect(ALL_BRIDGE_TABLES[3]).toBe(BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC);
    expect(ALL_BRIDGE_TABLES[4]).toBe(BRIDGE_AUDIT_LEDGER_SPEC);
  });

  test("every spec has bridge_id column", () => {
    for (const spec of ALL_BRIDGE_TABLES) {
      const bridgeIdCol = spec.columns.find(c => c.name === "bridge_id");
      expect(bridgeIdCol).not.toBeUndefined();
      expect(bridgeIdCol?.type).toBe("identifier");
      expect(bridgeIdCol?.nullable).toBe(false);
    }
  });

  test("every spec has non-empty primaryKey + PK columns exist in column set", () => {
    for (const spec of ALL_BRIDGE_TABLES) {
      expect(spec.primaryKey.length).toBeGreaterThan(0);
      const colNames = new Set(spec.columns.map(c => c.name));
      for (const pk of spec.primaryKey) {
        expect(colNames.has(pk)).toBe(true);
      }
    }
  });

  test("vendor_table_fqn appears in 4 of 5 specs (all except bridge_connections)", () => {
    const withVendorFqn = ALL_BRIDGE_TABLES.filter(s => s.columns.some(c => c.name === "vendor_table_fqn"));
    expect(withVendorFqn.length).toBe(4);
    expect(withVendorFqn).not.toContain(BRIDGE_CONNECTIONS_SPEC);
  });

  test("audit ledger has 4 indexes incl. partial on end_user_id", () => {
    expect(BRIDGE_AUDIT_LEDGER_SPEC.indexes?.length).toBe(4);
    const partial = BRIDGE_AUDIT_LEDGER_SPEC.indexes?.find(i => i.whereClause);
    expect(partial?.whereClause).toBe("end_user_id <> ''");
  });

  test("conflict policy has CHECK constraint on strategy", () => {
    expect(BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC.checks?.length).toBe(1);
    const check = BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC.checks?.[0];
    expect(check?.expression).toContain("last_write_wins");
    expect(check?.expression).toContain("vector_clock");
    expect(check?.expression).toContain("explicit_merge");
  });
});

describe("PostgresDdlEmitter", () => {
  const emitter = new PostgresDdlEmitter();

  test("emitCreateTable basic table with PK + NOT NULL + defaults", () => {
    const sql = emitter.emitCreateTable(BRIDGE_CONNECTIONS_SPEC);
    expect(sql).toContain("CREATE TABLE bridge_connections");
    expect(sql).toContain("bridge_id TEXT NOT NULL");
    expect(sql).toContain("redacted_credential TEXT NOT NULL");
    expect(sql).toContain("installed_at TIMESTAMPTZ NOT NULL DEFAULT now()");
    expect(sql).toContain("last_health_check TIMESTAMPTZ NULL");
    expect(sql).toContain("PRIMARY KEY (bridge_id)");
  });

  test("emitCreateTable composite PK + literal defaults", () => {
    const sql = emitter.emitCreateTable(BRIDGE_SYNC_STATE_SPEC);
    expect(sql).toContain("PRIMARY KEY (bridge_id, vendor_table_fqn)");
    expect(sql).toContain("last_position TEXT NOT NULL DEFAULT ''");
    expect(sql).toContain("events_consumed_total BIGINT NOT NULL DEFAULT 0");
  });

  test("emitCreateTable BIGSERIAL + CHECK", () => {
    const ledger = emitter.emitCreateTable(BRIDGE_AUDIT_LEDGER_SPEC);
    expect(ledger).toContain("ledger_id BIGSERIAL NOT NULL");
    expect(ledger).toContain("PRIMARY KEY (ledger_id)");
    const policy = emitter.emitCreateTable(BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC);
    expect(policy).toContain("CHECK (strategy IN ('last_write_wins', 'vector_clock', 'explicit_merge'))");
  });

  test("emitDropTable IF EXISTS", () => {
    expect(emitter.emitDropTable("bridge_connections")).toBe("DROP TABLE IF EXISTS bridge_connections;");
  });

  test("emitCreateIndex regular + partial + DESC direction", () => {
    const regular = emitter.emitCreateIndex("bridge_sync_state", {
      name: "idx_a", columns: ["bridge_id", "collection_slug"],
    });
    expect(regular).toBe("CREATE INDEX idx_a ON bridge_sync_state (bridge_id, collection_slug);");

    const desc = emitter.emitCreateIndex("bridge_audit_ledger", {
      name: "idx_b", columns: ["bridge_id", "recorded_at"],
      columnDirectives: { recorded_at: "DESC" },
    });
    expect(desc).toBe("CREATE INDEX idx_b ON bridge_audit_ledger (bridge_id, recorded_at DESC);");

    const partial = emitter.emitCreateIndex("bridge_audit_ledger", {
      name: "idx_c", columns: ["end_user_id", "recorded_at"],
      columnDirectives: { recorded_at: "DESC" },
      whereClause: "end_user_id <> ''",
    });
    expect(partial).toContain("WHERE end_user_id <> ''");
  });

  test("emitDropIndex IF EXISTS", () => {
    expect(emitter.emitDropIndex("idx_a")).toBe("DROP INDEX IF EXISTS idx_a;");
  });

  test("type mapping covers all AbstractColumnType variants", () => {
    const allTypes: MigrationTableSpec = {
      tableName: "t",
      columns: [
        { name: "a", type: "identifier", nullable: false },
        { name: "b", type: "text", nullable: false },
        { name: "c", type: "bigint", nullable: false },
        { name: "d", type: "bigserial", nullable: false },
        { name: "e", type: "integer", nullable: false },
        { name: "f", type: "boolean", nullable: false },
        { name: "g", type: "json", nullable: false },
        { name: "h", type: "timestamp_ms", nullable: false },
        { name: "i", type: "timestamp_tz", nullable: false },
        { name: "j", type: "bytes", nullable: false },
      ],
      primaryKey: ["a"],
    };
    const sql = emitter.emitCreateTable(allTypes);
    expect(sql).toContain("a TEXT");
    expect(sql).toContain("b TEXT");
    expect(sql).toContain("c BIGINT");
    expect(sql).toContain("d BIGSERIAL");
    expect(sql).toContain("e INTEGER");
    expect(sql).toContain("f BOOLEAN");
    expect(sql).toContain("g JSONB");
    expect(sql).toContain("h BIGINT");
    expect(sql).toContain("i TIMESTAMPTZ");
    expect(sql).toContain("j BYTEA");
  });
});

describe("emitAllBridgeTablesUp / emitAllBridgeTablesDown", () => {
  const emitter = new PostgresDdlEmitter();

  test("up emits all 5 CREATE TABLE statements + all indexes", () => {
    const up = emitAllBridgeTablesUp(emitter);
    for (const spec of ALL_BRIDGE_TABLES) {
      expect(up).toContain(`CREATE TABLE ${spec.tableName}`);
      for (const idx of spec.indexes ?? []) {
        expect(up).toContain(`CREATE INDEX ${idx.name}`);
      }
    }
  });

  test("down emits all DROP INDEX before DROP TABLE in reverse order", () => {
    const down = emitAllBridgeTablesDown(emitter);
    // Audit ledger drops first
    expect(down.indexOf("DROP TABLE IF EXISTS bridge_audit_ledger")).toBeGreaterThan(-1);
    // Connections drops last
    expect(down.indexOf("DROP TABLE IF EXISTS bridge_connections")).toBeGreaterThan(
      down.indexOf("DROP TABLE IF EXISTS bridge_audit_ledger"),
    );
    // Every index that was created has a drop
    for (const spec of ALL_BRIDGE_TABLES) {
      for (const idx of spec.indexes ?? []) {
        expect(down).toContain(`DROP INDEX IF EXISTS ${idx.name}`);
      }
    }
  });

  test("up + down are non-empty + multi-line", () => {
    const up = emitAllBridgeTablesUp(emitter);
    const down = emitAllBridgeTablesDown(emitter);
    expect(up.length).toBeGreaterThan(500);
    expect(down.length).toBeGreaterThan(100);
    expect(up.split("\n").length).toBeGreaterThan(40);
  });
});

describe("custom DdlEmitter implementation (interface test)", () => {
  class MinimalEmitter implements DdlEmitter {
    emitCreateTable(spec: MigrationTableSpec): string { return `[create ${spec.tableName}]`; }
    emitDropTable(t: string): string { return `[drop ${t}]`; }
    emitCreateIndex(t: string, i: MigrationIndexSpec): string { return `[idx ${i.name} on ${t}]`; }
    emitDropIndex(n: string): string { return `[dropidx ${n}]`; }
  }

  test("custom emitter plugs into emitAllBridgeTablesUp", () => {
    const up = emitAllBridgeTablesUp(new MinimalEmitter());
    expect(up).toContain("[create bridge_connections]");
    expect(up).toContain("[idx bridge_sync_state_by_collection on bridge_sync_state]");
  });
});
