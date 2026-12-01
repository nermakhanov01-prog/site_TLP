import type Database from "better-sqlite3";

export function parseCliArgs(argv?: string[]): {
  flag: (name: string) => boolean;
  option: (name: string) => string | undefined;
};
export function tableExists(db: Database.Database, name: string): boolean;
export function hasColumn(
  db: Database.Database,
  tableName: string,
  columnName: string
): boolean;
export function hasMigration(db: Database.Database, id: string): boolean;
export function countRows(db: Database.Database, table: string): number | null;
export function snapshotCounts(
  db: Database.Database,
  tables: readonly string[]
): Record<string, number | null>;
export function openDatabaseReadOnlySafe(dbPath: string): {
  db: Database.Database;
  close: () => void;
};
export function createVerifiedPreMigrationBackup(
  db: Database.Database,
  backupDir: string,
  prefix: string
): Promise<string>;
