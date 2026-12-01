/**
 * google-cloud-storage-bridge — K9O-stack-side bridge-state migration helpers.
 *
 * Consumes the canonical 5-table bridge-state schema from the shared
 * migration module in src/shared. Operators run
 * `getCanonicalBridgeStateDdlUp()` once per install; reverse via
 * `getCanonicalBridgeStateDdlDown()` on uninstall.
 *
 * The connection maps to bridge_connections, sync position to
 * bridge_sync_state, and audit plus the signed-URL log to bridge_audit_ledger;
 * events materialise into project collections via bulk-load, so no
 * GCS-specific tables are created.
 */

import {
  PostgresDdlEmitter,
  emitAllBridgeTablesUp,
  emitAllBridgeTablesDown,
  ALL_BRIDGE_TABLES,
  BRIDGE_CONNECTIONS_SPEC,
  BRIDGE_SYNC_STATE_SPEC,
  BRIDGE_SCHEMA_MAPPINGS_SPEC,
  BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC,
  BRIDGE_AUDIT_LEDGER_SPEC,
  type DdlEmitter,
  type MigrationTableSpec,
} from "./shared/index.ts";

export {
  ALL_BRIDGE_TABLES,
  BRIDGE_CONNECTIONS_SPEC,
  BRIDGE_SYNC_STATE_SPEC,
  BRIDGE_SCHEMA_MAPPINGS_SPEC,
  BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC,
  BRIDGE_AUDIT_LEDGER_SPEC,
  type DdlEmitter,
  type MigrationTableSpec,
};

export function getCanonicalBridgeStateDdlUp(
  emitter: DdlEmitter = new PostgresDdlEmitter(),
): string {
  return emitAllBridgeTablesUp(emitter);
}

export function getCanonicalBridgeStateDdlDown(
  emitter: DdlEmitter = new PostgresDdlEmitter(),
): string {
  return emitAllBridgeTablesDown(emitter);
}
