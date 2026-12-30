import { isBoardInkId } from "../board/BoardId";
import { DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER } from "./InkFolder";

export interface SplitInkAdapter {
	exists(p: string): Promise<boolean>;
	list?(p: string): Promise<{ files: string[]; folders: string[] }>;
	read(p: string): Promise<string>;
}

export interface SplitCounts {
	strokes: number;
	textBoxes: number;
	images: number;
}

export interface SplitPage {
	pageId: string;
	shownPath: string;
	hiddenPaths: string[];
	counts: Record<string, SplitCounts | "unreadable">;
	identical: boolean;
}

export interface SplitInkReport {
	folders: string[];
	scanned: number;
	split: SplitPage[];
	identicalOnly: number;
	unreadable: string[];
	enumerable: boolean;
}

const RECOVERY_COPY = /\.(damaged|conflict|superseded|flush-conflict)-\d+(-\d+)?\.json$/;

function baseName(path: string): string {
	const parts = path.replace(/\\/g, "/").split("/");
	return parts[parts.length - 1] ?? path;
}

function isPageFile(name: string): boolean {
	if (!name.endsWith(".json")) return false;
	if (RECOVERY_COPY.test(name)) return false;
	return name !== ".json";
}

export function splitInkFolders(configuredFolder: string): string[] {
	const out: string[] = [];
	for (const f of [configuredFolder, DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER]) {
		if (f !== "" && !out.includes(f)) out.push(f);
	}
	return out;
}

function countPage(text: string): SplitCounts | "unreadable" {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return "unreadable";
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		return "unreadable";
	}
	const obj = parsed as Record<string, unknown>;
	const len = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
	return {
		strokes: len(obj.strokes),
		textBoxes: len(obj.textBoxes),
		images: len(obj.images),
	};
}

export async function findSplitInk(
	adapter: SplitInkAdapter,
	configuredFolder: string
): Promise<SplitInkReport> {
	const folders = splitInkFolders(configuredFolder);
	const blind: SplitInkReport = {
		folders,
		scanned: 0,
		split: [],
		identicalOnly: 0,
		unreadable: [],
		enumerable: false,
	};
	if (!adapter.list) return blind;

	const byName = new Map<string, string[]>();
	let scanned = 0;
	for (const folder of folders) {
		let present: boolean;
		try {
			present = await adapter.exists(folder);
		} catch {
			return blind;
		}
		if (!present) continue;
		let listing: { files: string[]; folders: string[] };
		try {
			listing = await adapter.list(folder);
		} catch {
			return blind;
		}
		for (const file of listing.files) {
			const name = baseName(file);
			if (!isPageFile(name)) continue;
			if (isBoardInkId(name.slice(0, -".json".length))) continue;
			scanned++;
			const seen = byName.get(name);
			if (seen) seen.push(folder);
			else byName.set(name, [folder]);
		}
	}

	const split: SplitPage[] = [];
	const unreadable: string[] = [];
	let identicalOnly = 0;
	for (const [name, holders] of byName) {
		if (holders.length < 2) continue;
		const pageId = name.slice(0, -".json".length);
		const paths = holders.map((f) => `${f}/${name}`);
		const texts: Array<string | null> = [];
		for (const p of paths) {
			try {
				texts.push(await adapter.read(p));
			} catch {
				texts.push(null);
			}
		}
		const counts: Record<string, SplitCounts | "unreadable"> = {};
		let anyBad = false;
		paths.forEach((p, i) => {
			const text = texts[i];
			const c = typeof text === "string" ? countPage(text) : "unreadable";
			counts[p] = c;
			if (c === "unreadable") {
				anyBad = true;
				unreadable.push(p);
			}
		});
		const allSameBytes = texts.every((t) => typeof t === "string" && t === texts[0]);
		if (allSameBytes && !anyBad) {
			identicalOnly++;
			continue;
		}
		split.push({
			pageId,
			shownPath: paths[0]!,
			hiddenPaths: paths.slice(1),
			counts,
			identical: false,
		});
	}

	return { folders, scanned, split, identicalOnly, unreadable, enumerable: true };
}

function countsLine(c: SplitCounts | "unreadable"): string {
	if (c === "unreadable") return "unreadable";
	return `${c.strokes} strokes, ${c.textBoxes} text boxes, ${c.images} images`;
}

export function splitInkReportText(
	report: SplitInkReport,
	noteNames: Map<string, string>
): string {
	if (!report.enumerable) {
		return "This vault could not be listed, so nothing was checked. This is not a clean result.";
	}
	if (report.split.length === 0) {
		return (
			"No split ink files. Every note's ink is in one place.\n\n" +
			`Scanned ${report.scanned} sidecar files in: ${report.folders.join(", ")}.`
		);
	}
	const n = report.split.length;
	const parts: string[] = [
		n === 1
			? "1 note has ink in more than one folder."
			: `${n} notes have ink in more than one folder.`,
		"Both copies are on disk and nothing has been deleted. The app shows one of them;" +
			" the other is not visible in the app.",
	];
	for (const p of report.split) {
		const lines = [
			noteNames.get(p.pageId) ?? `${p.pageId} (no note found)`,
			`    shown:  ${p.shownPath}  ${countsLine(p.counts[p.shownPath] ?? "unreadable")}`,
		];
		for (const hidden of p.hiddenPaths) {
			lines.push(`    hidden: ${hidden}  ${countsLine(p.counts[hidden] ?? "unreadable")}`);
		}
		parts.push(lines.join("\n"));
	}
	if (report.identicalOnly > 0) {
		parts.push(
			`${report.identicalOnly} further pages have identical copies in two folders.` +
				" Those hold the same ink and are not split."
		);
	}
	parts.push("Nothing was changed. This command only looks.");
	return parts.join("\n\n");
}
