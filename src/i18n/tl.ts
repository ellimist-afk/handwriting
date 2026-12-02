import { getLanguage } from "obsidian";
import { EN } from "./en";
import { TABLES } from "./tables";

// Screen text in Obsidian's language; English when a language has no table or no entry.

export type Key = (typeof EN)[number];

type SlotsOf<S extends string> = S extends `${string}{${infer Name}}${infer Rest}` ? Name | SlotsOf<Rest> : never;
type SlotArgs<K extends string> = [SlotsOf<K>] extends [never] ? [] : [slots: { readonly [P in SlotsOf<K>]: string | number }];

/** One language: any entry may be missing (English shows). */
export type Table = { readonly [K in Key]?: string };

let table: Table | null | undefined;

function current(): Table | null {
	if (table === undefined) {
		let code = "en";
		try {
			code = getLanguage();
		} catch {
			// no language from the app: English
		}
		table = Object.prototype.hasOwnProperty.call(TABLES, code) ? TABLES[code]! : null;
	}
	return table;
}

/** Screen text for `key` with each {slot} filled in once, in Obsidian's language. */
export function tl<K extends Key>(key: K, ...args: SlotArgs<K>): string {
	const text = current()?.[key] ?? key;
	const slots = args[0] as Readonly<Record<string, string | number>> | undefined;
	if (!slots) return text;
	return text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => (Object.prototype.hasOwnProperty.call(slots, name) ? String(slots[name]) : whole));
}
