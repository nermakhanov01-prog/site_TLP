import type Database from "better-sqlite3";

export const INTEGRATIONS_OUTBOX_MIGRATION_ID: string;
export const INTEGRATIONS_OUTBOX_TABLES: string[];
export const OUTBOX_STATUSES_SQL_LIST: string;
export const LEAD_DELIVERY_SQL_LIST: string;
export const INTEGRATIONS_OUTBOX_SCHEMA_SQL: string;

export function tableExists(db: Database.Database, name: string): boolean;
export function hasColumn(
  db: Database.Database,
  tableName: string,
  columnName: string
): boolean;
export function upgradeLeadsTableInTx(db: Database.Database): void;
export function applyIntegrationsOutboxV1InTx(db: Database.Database): void;
export function rollbackIntegrationsOutboxV1InTx(db: Database.Database): void;
