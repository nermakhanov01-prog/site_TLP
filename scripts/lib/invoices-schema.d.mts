import type Database from "better-sqlite3";

export const INVOICES_MIGRATION_ID: string;
export const INVOICES_V2_MIGRATION_ID: string;
export const INVOICES_V3_MIGRATION_ID: string;
export const INVOICE_TABLES: string[];
export const INVOICES_SCHEMA_SQL: string;
export const INVOICES_V3_SCHEMA_SQL: string;
export const INVOICES_ROLLBACK_SQL: string;
export const INVOICES_SEED_SQL: string;

export function applyInvoicesV3InTx(db: Database.Database): void;
