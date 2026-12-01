import type Database from "better-sqlite3";

export const LEGACY_JSON_MIGRATION_ID: string;
export const CORE_TABLES: string[];
export const LEGACY_JSON_FILES: string[];
export const CORE_SCHEMA_SQL: string;

export type LegacyMigrationReport = {
  skipped: boolean;
  skipReason?: "already_migrated" | "non_empty_database";
  productsImported: number;
  clientsImported: number;
  ordersImported: number;
  orderItemsImported: number;
  leadsImported: number;
  totals: {
    products: number;
    clients: number;
    orders: number;
    orderItems: number;
    leads: number;
  };
};

export function inspectLegacyJsonFiles(
  jsonDir: string
): Array<{ file: string; sizeBytes: number }>;

export function importLegacyJsonInTx(
  db: Database.Database,
  jsonDir: string,
  options?: { force?: boolean }
): LegacyMigrationReport;
