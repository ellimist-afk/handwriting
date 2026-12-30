import { describe, expect, it } from "vitest";
import { codeOnly } from "../CodeOnly";

const SOURCES = Object.fromEntries(
	Object.entries(
		import.meta.glob("/src/**/*.ts", { query: "?raw", eager: true, import: "default" })
	)
		.filter(([file]) => !/\.test\.ts$|\.testutil\.ts$|\.test\.util\.ts$|^\/src\/testUtils\//.test(file))
		.map(([file, text]) => [file.slice("/src/".length), text])
);

const SITES: [string, string, string, number][] = [
	["PluginLifecycle.ts", "startBoardInk", "store.remove", 1],
	["board/BoardStore.ts", "merge", "this.retireInk", 1],
	["board/BoardStore.ts", "retire", "this.retireInk", 1],
	["board/BoardStore.ts", "retireInk", "host.remove", 1],
	["PluginLifecycle.ts", "keepBlockPairNow", "adapter.write", 2],
	["PluginLifecycle.ts", "keepBlockPairNow > check", "store.writeVerified", 2],
	["PluginLifecycle.ts", "keepPageNow", "adapter.write", 1],
	["PluginLifecycle.ts", "keepPageNow", "store.writeVerified", 1],
	["blocks/BlockKeepWiring.ts", "blockKeepHost", "store.remove", 1],
	["blocks/BlockKeepWiring.ts", "blockKeepHost > trashSvg", "fileManager.trashFile", 1],
	["blocks/BlockEmbedExtension.ts", "toDOM > pressBin", "places.remove", 1],
	["blocks/BlockSvgWiring.ts", "blockPlacesHost > remove", "keeper.remove", 1],
	["blocks/BlockSvgWiring.ts", "picturesFollowNote", "fileManager.renameFile", 1],
	["blocks/BlockSvgWiring.ts", "blockSvgHost > modify", "writeOverSvg", 1],
	["blocks/BlockSvgWriter.ts", "write", "host.modify", 1],
	["blocks/BlockSvgWriter.ts", "writeOnce", "this.write", 1],
	["export/AutoSvgCopy.ts", "copyOnce", "this.write", 1],
	["export/AutoSvgCopy.ts", "write", "host.modify", 2],
	["export/AutoSvgCopyHost.ts", "svgCopyHost > modify", "writeOverSvg", 1],
	["export/AutoSvgCopyHost.ts", "writeOverSvg", "adapter.write", 1],
	["export/AutoSvgCopyHost.ts", "writeOverSvg", "vault.modify", 1],
	["images/NoteImageFiles.ts", "createImage", "files.appendBinary", 2],
	["images/NoteImageFiles.ts", "createImage", "files.remove", 1],
	["images/NoteImageFiles.ts", "createImage", "files.rename", 2],
	["images/NoteImageFiles.ts", "createImage", "files.write", 2],
	["ink/RecycleOnDelete.ts", "recycleIfStillGone", "store.remove", 1],
	["pdf/PdfClaims.ts", "openRangedFile", "promises.open", 1],
	["pdf/PdfClaims.ts", "pairedInkLeaves", "store.remove", 1],
	["pdf/PdfInkStore.ts", "retireDeletedPathLoading", "store.remove", 1],
	["pdf/PdfTakeBack.ts", "takeBack", "disk.rename", 2],
	["pdf/PdfTakeBack.ts", "takeBack", "disk.write", 1],
	["persistence/ForkResolution.ts", "forkHostFor", "adapter.rename", 1],
	["persistence/ForkResolution.ts", "markResolved", "host.rename", 2],
	["persistence/InkFolder.ts", "migrateInkFolder", "adapter.rename", 1],
	["persistence/InkFolder.ts", "migrateInkFolder > moveOne", "adapter.rename", 2],
	["persistence/InkFolder.ts", "migrateInkFolder > send", "adapter.rename", 3],
	["persistence/PageIdentity.ts", "claimNotePageId", "vault.process", 1],
	["persistence/PageIdentity.ts", "resolveDuplicate", "store.remove", 2],
	["persistence/PageIdentity.ts", "resolveDuplicate", "vault.process", 1],
	["persistence/PageStoreAdopt.ts", "preserve > run", "adapter.write", 2],
	["persistence/PageStoreLoad.ts", "promoteTmpOverDamaged > run", "adapter.rename", 1],
	["persistence/PageStoreLoad.ts", "recoverFlushCarrier > run", "adapter.remove", 4],
	["persistence/PageStoreLoad.ts", "recoverFlushCarrier > run", "adapter.rename", 4],
	["persistence/PageStoreLoad.ts", "recoverFlushCarrier > run", "adapter.write", 2],
	["persistence/PageStoreLoad.ts", "restoreFirstOf", "adapter.rename", 1],
	["persistence/PageStoreLoad.ts", "settleLeftoverSaves > run", "adapter.remove", 2],
	["persistence/PageStoreLoad.ts", "settleLeftoverSaves > run", "adapter.rename", 2],
	["persistence/PageStoreLoad.ts", "putIn", "adapter.rename", 4],
	["persistence/PageStoreLoad.ts", "oweSave", "adapter.write", 1],
	["persistence/PageStoreRemove.ts", "clone > run > write", "adapter.rename", 1],
	["persistence/PageStoreRemove.ts", "clone > run > write", "adapter.write", 1],
	["persistence/PageStoreRemove.ts", "recycleFailedWrite > run", "adapter.write", 1],
	["persistence/PageStoreRemove.ts", "remove > run", "adapter.rename", 1],
	["persistence/PageStoreRemove.ts", "remove > run", "adapter.write", 1],
	["persistence/PageStoreRemove.ts", "remove > run > dropJudged", "adapter.remove", 1],
	["persistence/PageStoreRemove.ts", "remove > run > moveLive", "adapter.rename", 1],
	["persistence/PageStoreRemove.ts", "remove > run > recycleScratch", "adapter.rename", 3],
	["persistence/PageStoreRemove.ts", "remove > run > recycleScratch", "adapter.write", 1],
	["persistence/PageStoreSchedule.ts", "copiedBeside", "adapter.remove", 1],
	["persistence/PageStoreSchedule.ts", "copiedBeside", "adapter.rename", 1],
	["persistence/PageStoreSchedule.ts", "copiedBeside", "adapter.write", 1],
	["persistence/PageStoreSchedule.ts", "keepAsideUnderNow", "adapter.remove", 1],
	["persistence/PageStoreSchedule.ts", "keepAsideUnderNow", "adapter.rename", 3],
	["persistence/PageStoreSchedule.ts", "keepAsideUnderNow", "adapter.write", 2],
	["persistence/PageStoreSchedule.ts", "replaceLive", "adapter.remove", 2],
	["persistence/PageStoreSchedule.ts", "replaceLive", "adapter.rename", 3],
	["persistence/PageStoreSchedule.ts", "writeTmpNow", "adapter.write", 1],
	["persistence/PageStoreWrite.ts", "absorbProvisional", "adapter.rename", 1],
	["persistence/PageStoreWrite.ts", "cleanOnce", "adapter.remove", 1],
	["persistence/PageStoreWrite.ts", "cleanOnce", "adapter.rename", 2],
	["persistence/PageStoreWrite.ts", "flushToDisk", "promises.open", 1],
	["persistence/PageStoreWrite.ts", "keepWholeTmpAside", "adapter.rename", 1],
	["persistence/PageStoreWrite.ts", "writeLandedOver", "adapter.write", 1],
	["persistence/PageStoreWrite.ts", "writeNowInFlight", "adapter.remove", 2],
	["persistence/PageStoreWrite.ts", "writeNowInFlight", "adapter.rename", 5],
	["persistence/PageStoreWrite.ts", "writeNowInFlight", "adapter.write", 1],
	["persistence/PageStoreWrite.ts", "writeVerified", "adapter.write", 1],
	["recover/RecoverInk.ts", "recoverHostFor > write", "vault.process", 1],
	["recover/RecoverInk.ts", "recoverRow", "slides.write", 1],
	["recover/ReplaceInk.ts", "markPutBack", "adapter.rename", 1],
	["persistence/PageStoreAdopt.ts", "writeAdoptionPair", "this.writeVerified", 2],
	["persistence/PageStoreLoad.ts", "loadFromDisk", "this.promoteTmpOverDamaged", 1],
	["persistence/PageStoreLoad.ts", "loadFromDisk", "this.recoverFlushCarrier", 3],
	["persistence/PageStoreLoad.ts", "promoteTmpOverDamaged", "this.recoverFlushCarrier", 1],
	["persistence/PageStoreLoad.ts", "restoreFromTrash", "this.restoreFirstOf", 1],
	["persistence/PageStoreRemove.ts", "recycleFailedWrite > run", "this.recycleFailedWrite", 1],
	["persistence/PageStoreSchedule.ts", "keepAsideUnder", "this.keepAsideUnderNow", 1],
	["persistence/PageStoreSchedule.ts", "keepAsideUnderNow", "copiedBeside", 1],
	["persistence/PageStoreSchedule.ts", "keepAsideUnderNow", "replaceLive", 2],
	["persistence/PageStoreWrite.ts", "writeNowInFlight", "this.recycleFailedWrite", 1],
	["settings/PluginSettings.ts", "changeInkFolder", "migrateInkFolder", 1],
	["settings/PluginSettings.ts", "loadSettings", "migrateInkFolder", 1],
	["slides/SlidesRecovery.ts", "open", "factory.open", 1],
];

const NOT_FILES: [string, string, number][] = [
	["PluginLifecycle.ts", "out.delete", 1],
	["PluginOnload.ts", "escapeWindows.open", 1],
	["board/BoardController.ts", "store.open", 1],
	["blocks/BlockPlace.ts", "end.open", 1],
	["blocks/BlockPlaceRead.ts", "(expr).delete", 1],
	["images/NoteImageCopy.ts", "clipboard.write", 1],
	["ink/InkPresets.ts", "actions.remove", 1],
	["ink/StrokeIndex.ts", "this.remove", 1],
	["ink/StrokeMetrics.ts", "this.open", 7],
	["inline/AttachFollow.ts", "c.copy", 5],
	["inline/EmbedInkLines.ts", "held.copy", 1],
	["inline/InkOverlayCursors.ts", "classes.remove", 1],
	["inline/InkOverlayErase.ts", "idx.remove", 2],
	["inline/InkOverlayOps.ts", "idx.remove", 1],
	["inline/LineAnchor.ts", "c.copy", 1],
	["inline/LineAnchor.ts", "this.append", 4],
	["pdf/PdfClaims.ts", "owedChange.delete", 1],
	["pdf/PdfSeenPaths.ts", "this.write", 4],
	["pdf/PdfTextBar.ts", "host.copy", 1],
	["persistence/PageIdentity.ts", "tracked.delete", 4],
	["persistence/PageStorePaths.ts", "all.delete", 1],
	["recover/FindInk.ts", "host.copy", 1],
	["slides/SlidesPersistence.ts", "took.delete", 2],
	["update/UpdateNotice.ts", "settings.open", 1],
];

const NAMED_DELETES: [string, string, string, number][] = [
	["images/NoteImageFiles.ts", "createImage", "files.remove", 1],
	["pdf/PdfInkStore.ts", "retireDeletedPathLoading", "store.remove", 1],
	["persistence/PageStoreLoad.ts", "recoverFlushCarrier > run", "adapter.remove", 4],
	["persistence/PageStoreLoad.ts", "settleLeftoverSaves > run", "adapter.remove", 2],
	["persistence/PageStoreRemove.ts", "remove > run > dropJudged", "adapter.remove", 1],
	["persistence/PageStoreSchedule.ts", "keepAsideUnderNow", "adapter.remove", 1],
	["persistence/PageStoreSchedule.ts", "replaceLive", "adapter.remove", 2],
	["persistence/PageStoreWrite.ts", "cleanOnce", "adapter.remove", 1],
	["persistence/PageStoreWrite.ts", "writeNowInFlight", "adapter.remove", 2],
];

const VERBS =
	/^(remove|rename|write|writeBinary|append|appendBinary|process|copy|rmdir|trashLocal|trashSystem|delete|trash|modify|modifyBinary|trashFile|renameFile|unlink|unlinkSync|rm|rmSync|rmdirSync|renameSync|writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|cp|cpSync|truncate|truncateSync|open|openSync|writeSync)$/;

const HELPERS = /^(writeVerified|recoverFlushCarrier|promoteTmpOverDamaged|restoreFirstOf|keepAsideUnderNow|recycleFailedWrite|retireInk)$/;

const BARE = /(?<![\w$.])(migrateInkFolder|replaceLive|copiedBeside|writeOverSvg)\s*\(/g;

const FILE_HOLDERS = /^(adapter|vault|fileManager|host|fs|fsp|promises|this)$|store$/i;

const MAP_SET = [
	/([A-Za-z_$][\w$]*)\s*(?:\?\?|\|\|)?=\s*\(?\s*new\s+(?:Weak)?(?:Map|Set)\b/g,
	/([A-Za-z_$][\w$]*)\s*[?!]?:\s*(?:Readonly)?(?:Weak)?(?:Map|Set)\s*</g,
	/([A-Za-z_$][\w$]*)\s*=\s*\(\s*(?:this\.)?[A-Za-z_$][\w$]*\s*\?\?=\s*new\s+(?:Weak)?(?:Map|Set)\b/g,
];

const mapSetNames = (text: string): Set<string> => new Set(MAP_SET.flatMap((r) => [...text.matchAll(r)].map((m) => m[1] ?? "")));

const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "return", "await", "new", "typeof", "do", "else", "try", "with", "function", "yield", "void", "delete", "in", "of", "case"]);

const width = (line: string): number => {
	let n = 0;
	for (const ch of line) {
		if (ch === "\t") n += 4;
		else if (ch === " ") n += 1;
		else break;
	}
	return n;
};

const afterParens = (text: string, start: number): string => {
	let depth = 0;
	for (let i = start; i < text.length; i++) {
		const c = text[i];
		if (c === "(") depth++;
		else if (c === ")" && --depth === 0) {
			const end = text.indexOf("\n", i);
			return text.slice(i + 1, end >= 0 ? end : text.length);
		}
	}
	return "";
};

const openParen = (text: string, end: number): number => {
	let depth = 0;
	for (let i = end; i >= 0; i--) {
		const c = text[i];
		if (c === ")") depth++;
		else if (c === "(" && --depth === 0) return i;
	}
	return -1;
};

const declName = (text: string, lineStart: number, line: string): string | null => {
	let m = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line);
	if (m) return m[1] ?? null;
	m =
		/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.exec(line) ??
		/^\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\s+)?(function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.exec(line);
	if (m) {
		const name = m[1] ?? null;
		const kind = m[2] ?? "";
		if (kind.startsWith("function") || kind.includes("=>")) return name;
		const rest = afterParens(text, lineStart + m.index + m[0].length - 1);
		return /^\s*(?::[^=]*)?=>/.test(rest) ? name : null;
	}
	m = /^\s*(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(line);
	const method = m?.[1];
	if (m && method && !KEYWORDS.has(method)) {
		const rest = afterParens(text, lineStart + m[0].length - 1);
		return /^\s*(?::.*)?\{\s*$/.test(rest) && !rest.includes("=>") ? method : null;
	}
	return null;
};

const enclosing = (text: string, lines: string[], starts: number[], at: number): string => {
	let low = width(lines[at] ?? "");
	const chain: string[] = [];
	for (let i = at - 1; i >= 0; i--) {
		const line = lines[i] ?? "";
		if (!line.trim()) continue;
		const w = width(line);
		if (w >= low) continue;
		if (/^\s*[)\]]/.test(line)) {
			low = w + 1;
			continue;
		}
		const name = declName(text, starts[i] ?? 0, line);
		const opens = line.split("{").length - 1;
		if (name && opens > 0 && opens === line.split("}").length - 1) continue;
		if (name) chain.unshift(name);
		low = w;
	}
	return chain.join(" > ") || "(module)";
};

const boundToHolder = (text: string, name: string): boolean =>
	[...text.matchAll(new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}\\s*(?:[?!]?:[^=;\\n]*)?=(?![=>])\\s*([A-Za-z_$][\\w$]*(?:\\s*[?!]?\\.\\s*[A-Za-z_$][\\w$]*)*)`, "g"))].some(
		(m) => FILE_HOLDERS.test((m[1] ?? "").split(".").pop()?.replace(/[\s?!]/g, "") ?? "")
	);

const letOff = (text: string, start: number, end: number, recv: string, verb: string, names: Set<string>): boolean => {
	if (FILE_HOLDERS.test(recv)) return false;
	if (/^\s*(?:\?\.)?\s*\(\s*\)/.test(text.slice(end, end + 40))) return true;
	if (recv === "classList" && verb === "remove") return true;
	if (verb !== "delete") return false;
	if (names.has(recv)) return !boundToHolder(text, recv);
	const open = recv === "(expr)" ? openParen(text, start) : -1;
	return open >= 0 && names.has(/([A-Za-z_$][\w$]*)\s*\??\.\s*get\s*$/.exec(text.slice(Math.max(0, open - 80), open))?.[1] ?? "");
};

function findSites(file: string, source: string, names?: Set<string>): string[] {
	const text = codeOnly(source);
	const known = names ?? mapSetNames(text);
	const lines = text.split("\n");
	const starts: number[] = [];
	let pos = 0;
	for (const line of lines) {
		starts.push(pos);
		pos += line.length + 1;
	}
	const hits: [number, string][] = [];
	const site = /(?=(?:(?<![\w$])([A-Za-z_$][\w$]*)|([)\]]))\s*!?\s*\??\.\s*([A-Za-z_$][\w$]*)(?![\w$]))/g;
	for (let m = site.exec(text); m; m = site.exec(text)) {
		site.lastIndex = m.index + 1;
		const recv = m[1] ?? (m[2] === ")" ? "(expr)" : "[expr]");
		const verb = m[3] ?? "";
		const end = text.indexOf(verb, m.index + (m[1]?.length ?? 1)) + verb.length;
		const helper = /^this$|store$/i.test(recv) && HELPERS.test(verb);
		if (helper || (VERBS.test(verb) && !letOff(text, m.index, end, recv, verb, known))) hits.push([m.index, `${recv}.${verb}`]);
	}
	for (const m of text.matchAll(BARE)) {
		if (!/function\s*\*?\s*$/.test(text.slice(Math.max(0, m.index - 12), m.index))) hits.push([m.index, m[1] ?? ""]);
	}
	return hits
		.sort((a, b) => a[0] - b[0])
		.map(([offset, call]) => {
			let at = 0;
			while (at + 1 < starts.length && (starts[at + 1] ?? Infinity) <= offset) at++;
			return `${file}|${enclosing(text, lines, starts, at)}|${call}`;
		});
}

const tally = (keys: string[]): Map<string, number> => {
	const counts = new Map<string, number>();
	for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
	return counts;
};

const listed = (rows: [string, string, string, number][]): Map<string, number> =>
	new Map(rows.map(([file, fn, call, n]) => [`${file}|${fn}|${call}`, n]));

const SRC_NAMES = new Set(Object.values(SOURCES).flatMap((text) => [...mapSetNames(codeOnly(text))]));

const FOUND = tally(Object.entries(SOURCES).flatMap(([file, text]) => findSites(file, text, SRC_NAMES)));

describe("never lose ink: the file-op sites in src", () => {
	it("every site is on the list, and every listed site is still there", () => {
		const want = listed(SITES);
		const quiet = new Map(NOT_FILES.map(([file, call, n]) => [`${file}|${call}`, n]));
		const heard = new Map<string, number>();
		const problems: string[] = [];
		for (const [key, n] of FOUND) {
			const [file, , call] = key.split("|");
			const loose = `${file ?? ""}|${call ?? ""}`;
			if (!want.has(key) && quiet.has(loose)) heard.set(loose, (heard.get(loose) ?? 0) + n);
			else if (!want.has(key)) problems.push(`not on the list: ${key.replace(/\|/g, " + ")} (${n})`);
			else if (want.get(key) !== n) problems.push(`count changed: ${key.replace(/\|/g, " + ")} listed ${want.get(key)}, found ${n}`);
		}
		for (const key of want.keys()) if (!FOUND.has(key)) problems.push(`listed site gone: ${key.replace(/\|/g, " + ")}`);
		for (const [loose, n] of quiet) {
			if (heard.get(loose) !== n) problems.push(`no-file call count changed: ${loose.replace(/\|/g, " + ")} listed ${n}, found ${heard.get(loose) ?? 0}`);
		}
		expect(problems).toEqual([]);
	});

	it("the scan reads src and finds at least the listed count", () => {
		const want = listed(SITES);
		const total = [...FOUND].reduce((a, [key, n]) => a + (want.has(key) ? n : 0), 0);
		expect(Object.keys(SOURCES).length).toBeGreaterThan(250);
		expect(total).toBeGreaterThanOrEqual(SITES.reduce((a, [, , , n]) => a + n, 0));
		expect(total).toBeGreaterThanOrEqual(75);
		expect(SRC_NAMES.size).toBeGreaterThan(200);
	});

	it("the named delete calls are all found", () => {
		for (const [key, n] of listed(NAMED_DELETES)) expect(FOUND.get(key), key).toBe(n);
		expect(NAMED_DELETES.reduce((a, [, , , n]) => a + n, 0)).toBe(15);
	});
});

describe("never lose ink: the scan itself", () => {
	it("names a planted call by its function and catches a bound alias", () => {
		const src = [
			"export class Box {",
			"\tasync wipe(path: string): Promise<void> {",
			"\t\tconst adapter = this.app.vault.adapter;",
			"\t\tawait adapter.remove(path);",
			"\t\tconst go = async () => {",
			"\t\t\tawait this.app.vault.adapter.write(path, \"[]\");",
			"\t\t};",
			"\t\tconst again = adapter.rename?.bind(adapter);",
			"\t}",
			"}",
		].join("\n");
		expect(findSites("x.ts", src)).toEqual(["x.ts|wipe|adapter.remove", "x.ts|wipe > go|adapter.write", "x.ts|wipe|adapter.rename"]);
	});

	it("ignores comments and calls that touch no file", () => {
		const src = [
			"function tidy(el: HTMLElement, seen: Map<string, number>): void {",
			"\t// adapter.remove(path) would be a site",
			"\tel.classList.remove(\"x\");",
			"\tseen.delete(\"y\");",
			"\tel.remove();",
			"}",
		].join("\n");
		expect(findSites("y.ts", src)).toEqual([]);
	});

	it("names a multi-line signature, a store trash call and the path helpers", () => {
		const src = [
			"export async function migrateInkFolder(a: Adapter, from: string, to: string): Promise<void> {}",
			"async function retire(this: Thing,",
			"\tid: string,",
			"): Promise<boolean> {",
			"\tawait this.writeVerified(id, \"p\", \"t\");",
			"\tawait migrateInkFolder(this.app.vault.adapter, \"x\", \"y\");",
			"\treturn this.store.remove(id);",
			"}",
		].join("\n");
		expect(findSites("z.ts", src)).toEqual([
			"z.ts|retire|this.writeVerified",
			"z.ts|retire|migrateInkFolder",
			"z.ts|retire|store.remove",
		]);
	});

	it("fails closed: a file verb on any receiver is a site unless it touches no file", () => {
		const one = (body: string): string[] =>
			findSites("persistence/PageStoreScratch.ts", `async function scratch(this: PageStore, id: string): Promise<void> {\n\t${body}\n}`);
		const at = (call: string): string[] => [`persistence/PageStoreScratch.ts|scratch|${call}`];
		expect(one("await disk.rename(id, \"b\");")).toEqual(at("disk.rename"));
		expect(one("await this.remove(id);")).toEqual(at("this.remove"));
		expect(one("await thing.remove(id);")).toEqual(at("thing.remove"));
		expect(one("void host.copy(id);")).toEqual(at("host.copy"));
		expect(one("await (adapter as Adapter).remove(id);")).toEqual(at("(expr).remove"));
		expect(one("await kept!.write(id, \"x\");")).toEqual(at("kept.write"));
		expect(one("await replaceLive(this, id, \"t\");")).toEqual(at("replaceLive"));
		expect(one("const seen = new Map<string, number>();\n\tseen.delete(id);")).toEqual([]);
		expect(one("const byPage = new Map<string, Set<string>>();\n\tbyPage.get(id)?.delete(\"p\");")).toEqual([]);
		expect(one("el.remove();")).toEqual([]);
		expect(one("this.remove();")).toEqual(at("this.remove"));
	});

	it("a Map or Set name that the same file binds to a file holder is not let off", () => {
		const one = (body: string): string[] =>
			findSites("persistence/PageStoreScratch.ts", `async function scratch(this: PageStore, id: string): Promise<void> {\n\t${body}\n}`, new Set(["seen"]));
		const at = (call: string): string[] => [`persistence/PageStoreScratch.ts|scratch|${call}`];
		expect(one("const seen = this.app.vault;\n\tawait seen.delete(id);")).toEqual(at("seen.delete"));
		expect(one("const seen = plugin.app.vault.adapter;\n\tawait seen.delete(id);")).toEqual(at("seen.delete"));
		expect(one("let seen = app.fileManager;\n\tawait seen.delete(id);")).toEqual(at("seen.delete"));
		expect(one("const seen = this.store;\n\tawait seen.delete(id);")).toEqual(at("seen.delete"));
		expect(one("const seen = adapter;\n\tawait seen.delete(id);")).toEqual(at("seen.delete"));
		expect(one("const seen = vault;\n\tawait seen.delete(id);")).toEqual(at("seen.delete"));
		expect(one("let seen;\n\tseen = this.app.vault;\n\tawait seen.delete(id);")).toEqual(at("seen.delete"));
		expect(one("const seen = this.app.vault as Vault;\n\tawait seen.delete(id);")).toEqual(at("seen.delete"));
		expect(one("if (seen === adapter) seen.delete(id);")).toEqual([]);
		expect(one("seen.delete(id);")).toEqual([]);
		expect(one("const seen = new Set<string>();\n\tseen.delete(id);")).toEqual([]);
	});

	it("a one-line function above is no scope", () => {
		const src = [
			"export function stampOf(id: string): string { return id; }",
			"",
			"\tasync function save(this: PageStore, path: string): Promise<void> {",
			"\t\tawait this.app.vault.adapter.write(path, \"[]\");",
			"\t}",
		].join("\n");
		expect(findSites("w.ts", src)).toEqual(["w.ts|save|adapter.write"]);
	});
});
