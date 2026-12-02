import type { Table } from "./tl";

/** Tables by Obsidian language code. Exact codes only: "zh" (Simplified) never reads "zh-TW". */
export const TABLES: Readonly<Record<string, Table>> = {};
