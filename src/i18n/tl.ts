import { getLanguage } from "obsidian";
import { EN } from "./en";
import { TABLES } from "./tables";

export type Key = (typeof EN)[number];

type SlotsOf<S extends string> = S extends `${string}{${infer Name}}${infer Rest}` ? Name | SlotsOf<Rest> : never;
type SlotArgs<K extends string> = [SlotsOf<K>] extends [never] ? [] : [slots: { readonly [P in SlotsOf<K>]: string | number }];

export type Table = { readonly [K in Key]?: string };

let table: Table | null | undefined;

function current(): Table | null {
	if (table === undefined) {
		let code = "en";
		try {
			code = getLanguage();
		} catch {
			/* empty */
		}
		table = Object.prototype.hasOwnProperty.call(TABLES, code) ? TABLES[code]! : null;
	}
	return table;
}

export function tl<K extends Key>(key: K, ...args: SlotArgs<K>): string {
	const text = current()?.[key] ?? key;
	const slots = args[0] as Readonly<Record<string, string | number>> | undefined;
	if (!slots) return text;
	return text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => (Object.prototype.hasOwnProperty.call(slots, name) ? String(slots[name]) : whole));
}
