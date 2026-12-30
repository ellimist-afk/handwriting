import { describe, expect, it } from "vitest";
import { transformSync } from "esbuild";
import { stripMarkdownExtension } from "./util/MarkdownPath";
import mainSource from "./main.ts?raw";
import commandsSource from "./commands/RegisterCommands.ts?raw";
import exportCommandsSource from "./commands/RegisterExportCommands.ts?raw";
import snipsSource from "./export/Snips.ts?raw";
import { createFreshFile } from "./export/CreateFreshFile";
import { inkToSvg } from "./ink/SvgExport";
import { EXPORT_PAGE_DARK, exportPageNow, inkToExportPdf, inkToPdf, PDF_PAGE_WHITE } from "./ink/InkPdf";
import { noticeUnseenInk } from "./inline/EmbedInkPrint";
import { bytesOf } from "./pdf/PdfSyntax";
import { appendInkToPdf, flattenedPdfPath } from "./ink/InkPdfAppend";
import type { InkStroke } from "./ink/Stroke";
import { tl } from "./i18n/tl";

const source = [mainSource, commandsSource, exportCommandsSource].join("\n").replace(/\r\n/g, "\n");
const snips = snipsSource.replace(/\r\n/g, "\n");

function slice(startMarker: string, endMarker: string, text: string = source): string {
	expect(text.split(startMarker), `start marker not unique: ${startMarker}`).toHaveLength(2);
	const start = text.indexOf(startMarker);
	const end = text.indexOf(endMarker, start + startMarker.length);
	expect(end, `end marker missing after: ${startMarker}`).toBeGreaterThan(start);
	return text.slice(start, end + endMarker.length);
}

const SVG_BLOCK = slice('\t\tthis.addCommand({\n\t\t\tid: "export-ink-svg",', "\n\t\t});");
const PDF_BLOCK = slice('\t\tthis.addCommand({\n\t\t\tid: "export-ink-pdf",', "\n\t\t});");
const FLATTEN_BLOCK = slice(
	"\tasync function flattenPdf(this: HandwritingPlugin, file: TFile, id: string): Promise<void> {",
	"\n\t}",
	snips
);

expect(SVG_BLOCK).toContain("createFreshFile(");
expect(PDF_BLOCK).toContain("createFreshFile(");
expect(FLATTEN_BLOCK).toContain("createFreshFile(");
expect(SVG_BLOCK.match(/this\.firstFreePath\(/g)).toHaveLength(1);
expect(PDF_BLOCK.match(/this\.firstFreePath\(/g)).toHaveLength(1);
expect(FLATTEN_BLOCK.match(/this\.firstFreePath\(/g)).toHaveLength(1);

const js = (code: string): string => transformSync(code, { loader: "ts", target: "es2022" }).code;

type Deps = Record<string, unknown>;
const build = (code: string, given: Deps): unknown => {
	const deps: Deps = { stripMarkdownExtension, tl, ...given };
	const names = Object.keys(deps);
	return new Function(...names, js(code))(...names.map((n) => deps[n]));
};

function registerCommand(block: string, deps: Deps, host: PluginStub): CommandSpec {
	let captured: CommandSpec | null = null;
	const self = { ...host, addCommand: (spec: CommandSpec) => void (captured = spec) };
	(build(`return function () { ${block} }`, deps) as (this: unknown) => void).call(self);
	expect(captured, "the registration did not call addCommand").not.toBeNull();
	return captured!;
}

type CommandSpec = { checkCallback: (checking: boolean) => boolean };
type PluginStub = Record<string, unknown>;

const strokeAt = (id: string, x: number): InkStroke => ({
	id,
	color: "#123456",
	width: 2,
	tool: "pen",
	points: [
		{ x, y: x, pressure: 0.5, t: 0 },
		{ x: x + 40, y: x + 25, pressure: 0.5, t: 8 },
		{ x: x + 80, y: x + 5, pressure: 0.5, t: 16 },
	],
	bbox: { x: x - 2, y: x - 2, width: 84, height: 31 },
	createdAt: 1,
});

const toLatin1 = (bytes: Uint8Array): string => {
	let out = "";
	for (const b of bytes) out += String.fromCharCode(b);
	return out;
};
const fromLatin1 = (s: string): Uint8Array => {
	const a = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 0xff;
	return a;
};

const SNAPSHOT_A = [strokeAt("a1", 10)];
const REAL_PDF = toLatin1(bytesOf(inkToPdf([strokeAt("seed", 60)])!));
const SNAPSHOT_B = [strokeAt("b1", 300), strokeAt("b2", 420)];

const deferred = <T,>() => {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	promise.catch(() => {});
	return { promise, resolve, reject };
};

const settleMicrotasks = async (rounds = 30): Promise<void> => {
	for (let i = 0; i < rounds; i++) await Promise.resolve();
};

const textOf = (v: unknown): string =>
	typeof v === "string" ? v : toLatin1(new Uint8Array(v as ArrayBuffer));

function makeVault(seed: Record<string, string> = {}) {
	const files = new Map<string, string>(Object.entries(seed));
	const writes: string[] = [];
	let hold: Promise<unknown> | null = null;
	const write = async (path: string, data: unknown): Promise<void> => {
		await Promise.resolve();
		files.has(path);
		if (hold) {
			const h = hold;
			hold = null;
			await h;
		}
		writes.push(path);
		files.set(path, textOf(data));
	};
	return {
		files,
		writes,
		holdNextWrite(p: Promise<unknown>) {
			hold = p;
		},
		vault: {
			adapter: {
				exists: async (path: string) => {
					await Promise.resolve();
					return files.has(path);
				},
			},
			create: write,
			createBinary: write,
			readBinary: async (f: { path: string }) => {
				await Promise.resolve();
				return fromLatin1(files.get(f.path) ?? "").buffer;
			},
		},
	};
}

function watchedHelper(tag: string, log: string[]) {
	return <T,>(
		choose: () => Promise<string>,
		create: (path: string) => Promise<T>,
		attempts?: number
	): Promise<{ path: string; result: T }> =>
		createFreshFile(
			async () => {
				log.push(`${tag}:choose`);
				return choose();
			},
			async (p) => {
				log.push(`${tag}:create`);
				return create(p);
			},
			attempts
		);
}

const firstFreePathOn = (vault: { adapter: { exists(p: string): Promise<boolean> } }) =>
	async function (candidate: (n: number) => string): Promise<string> {
		for (let n = 1; ; n++) {
			const path = candidate(n);
			if (!(await vault.adapter.exists(path))) return path;
		}
	};

const notices: string[] = [];
const Notice = class {
	constructor(message: string) {
		notices.push(message);
	}
};
const runDetached = (p: Promise<unknown>, _what: string, onFail?: () => void): void => {
	p.catch(() => onFail?.());
};

type Caller = {
	name: string;
	fire(strokes: InkStroke[], tag: string, log: string[]): Promise<void> | void;
	destinations: [string, string];
	existing: Record<string, string>;
	expected(strokes: InkStroke[]): string;
};

describe("two overlapping exports keep both snapshots", () => {
	for (const kind of ["svg", "ink-pdf", "flatten"] as const) {
		it(`${kind}: B does not choose while A's write is held, and both snapshots survive`, async () => {
			notices.length = 0;
			const log: string[] = [];
			const seed: Record<string, string> =
				kind === "flatten"
					? { "note.pdf": REAL_PDF, "note.flattened.pdf": "PRE-EXISTING FLATTEN" }
					: { "note.md": "# note", [`note.ink.${kind === "svg" ? "svg" : "pdf"}`]: "PRE-EXISTING EXPORT" };
			const host = makeVault(seed);
			const beforeBytes = new Map(host.files);

			const fire = (strokes: InkStroke[], tag: string): Promise<unknown> => {
				const stub: PluginStub = {
					app: { workspace: { getActiveViewOfType: () => null, getActiveFile: () => ({ path: "note.md", extension: "md" }) }, vault: host.vault },
					firstFreePath: firstFreePathOn(host.vault),
					exportedStrokes: () => strokes,
					pdfStore: { strokes: () => strokes },
					settings: { inkPdfColorMode: "darken" },
				};
				const deps: Deps = {
					inlineInk: { hasInk: () => true, strokes: () => strokes },
					inkToSvg,
					inkToPdf,
					inkToExportPdf,
					exportPageNow,
					noticeUnseenInk,
					EXPORT_PAGE_DARK,
					PDF_PAGE_WHITE,
					bytesOf,
					appendInkToPdf,
					flattenedPdfPath,
					Notice,
					runDetached,
					createFreshFile: watchedHelper(tag, log),
				};
				if (kind === "flatten") {
					const flattenPdf = build(`"use strict";\nreturn ${FLATTEN_BLOCK.trimStart()}`, deps) as (
						this: unknown,
						f: unknown,
						id: string
					) => Promise<void>;
					return flattenPdf.call(stub, { path: "note.pdf" }, "id");
				}
				const spec = registerCommand(kind === "svg" ? SVG_BLOCK : PDF_BLOCK, deps, stub);
				spec.checkCallback(false);
				return Promise.resolve();
			};

			const held = deferred<void>();
			host.holdNextWrite(held.promise);

			const a = fire(SNAPSHOT_A, "A");
			a.catch(() => {});
			await settleMicrotasks();
			expect(log.filter((l) => l.startsWith("A:")).length, "A never entered the helper").toBeGreaterThan(0);

			const b = fire(SNAPSHOT_B, "B");
			b.catch(() => {});
			try {
				await settleMicrotasks();
				expect(
					log.filter((l) => l.startsWith("B:")),
					`B entered the helper while A's write was held: ${JSON.stringify(log)}`
				).toEqual([]);
			} finally {
				held.resolve();
			}

			await Promise.all([a, b]);
			await settleMicrotasks();

			expect(new Set(host.writes).size, `both exports wrote to: ${JSON.stringify(host.writes)}`).toBe(2);
			for (const [path, bytes] of beforeBytes) {
				expect(host.files.get(path), `pre-existing ${path} was overwritten`).toBe(bytes);
			}
		});
	}

	it("serial control: two exports one after the other already keep both, and still do", async () => {
		notices.length = 0;
		const log: string[] = [];
		const host = makeVault({ "note.md": "# note" });
		const fire = (strokes: InkStroke[], tag: string) => {
			const stub: PluginStub = {
				app: { workspace: { getActiveViewOfType: () => null, getActiveFile: () => ({ path: "note.md", extension: "md" }) }, vault: host.vault },
				firstFreePath: firstFreePathOn(host.vault),
				exportedStrokes: () => strokes,
			};
			const spec = registerCommand(SVG_BLOCK, {
				inlineInk: { hasInk: () => true, strokes: () => strokes },
				inkToSvg,
				Notice,
				runDetached,
				createFreshFile: watchedHelper(tag, log),
			}, stub);
			spec.checkCallback(false);
		};
		fire(SNAPSHOT_A, "A");
		await settleMicrotasks();
		fire(SNAPSHOT_B, "B");
		await settleMicrotasks();
		expect(new Set(host.writes).size).toBe(2);
		expect(host.writes).toEqual(["note.ink.svg", "note.ink-2.svg"]);
	});

	it("checking=true mutates nothing", async () => {
		const host = makeVault({ "note.md": "# note" });
		const stub: PluginStub = {
			app: { workspace: { getActiveViewOfType: () => null, getActiveFile: () => ({ path: "note.md", extension: "md" }) }, vault: host.vault },
			firstFreePath: firstFreePathOn(host.vault),
			exportedStrokes: () => SNAPSHOT_A,
		};
		const spec = registerCommand(SVG_BLOCK, {
			inlineInk: { hasInk: () => true, strokes: () => SNAPSHOT_A },
			inkToSvg,
			Notice,
			runDetached,
			createFreshFile: watchedHelper("probe", []),
		}, stub);
		expect(spec.checkCallback(true)).toBe(true);
		await settleMicrotasks();
		expect(host.writes).toEqual([]);
	});
});
