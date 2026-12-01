/**
 * Typed TypeScript wrapper over the single canonical legacy JSON importer in
 * `scripts/lib/core-schema.mjs`.
 *
 * Legacy JSON import is NEVER executed automatically during runtime DB startup;
 * it may only be invoked through an explicit, controlled migration procedure.
 */
import type Database from "better-sqlite3";
import {
  importLegacyJsonInTx as importLegacyJsonCore,
  inspectLegacyJsonFiles,
  LEGACY_JSON_MIGRATION_ID,
  type LegacyMigrationReport,
} from "../../scripts/lib/core-schema.mjs";

export { inspectLegacyJsonFiles, LEGACY_JSON_MIGRATION_ID, type LegacyMigrationReport };

export function importLegacyJsonInTx(
  db: Database.Database,
  jsonDir: string,
  options?: { force?: boolean }
): LegacyMigrationReport {
  return importLegacyJsonCore(db, jsonDir, options);
}
