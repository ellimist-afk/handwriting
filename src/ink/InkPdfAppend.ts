import { InkStroke } from "./Stroke";
import { HIGHLIGHTER_ALPHA } from "./PenStyle";
import { normalizeInkColor } from "./InkColor";
import { flattenAutoInkColor } from "./InkTheme";
import { highlightFills, inkPdfContent, PdfPageAssumption, pdfPageDestination, pdfNum } from "./InkPdf";
import { pageShade, pageTone, toneUnder } from "./InkPdfPageShade";
import {
	PdfDoc,
	PdfPageInfo,
	asRef,
	bytesOf,
	dictEntries,
	objectBody,
	pdfPages,
	readPdf,
	setEntries,
} from "../pdf/PdfSyntax";
import { tl } from "../i18n/tl";

export type AppendResult =
	| { ok: true; bytes: Uint8Array; leftOut: number }
	| { ok: false; reason: string };

const GS_BASE = "HwAlpha";

const GROUP_BASE = "HwHighlights";

export function pageMatrix(page: PdfPageInfo, userUnit = 1): { cm: string | null; flipHeight: number } {
	const upright = turnOf(page);
	if (userUnit === 1) return upright;
	const k = unitNum(1 / userUnit);
	const scale = `${k} 0 0 ${k} 0 0`;
	return { cm: upright.cm === null ? scale : `${upright.cm} cm ${scale}`, flipHeight: upright.flipHeight * userUnit };
}

function unitNum(v: number): string {
	const s = v.toFixed(9).replace(/0+$/, "").replace(/\.$/, "");
	return s === "-0" || s === "" ? "0" : s;
}

function userUnitOf(doc: PdfDoc, page: PdfPageInfo): number {
	const body = objectBody(doc, page.num);
	if (body === null) return 1;
	let v = dictEntries(body).get("/UserUnit");
	const ref = asRef(v);
	if (ref !== null) v = objectBody(doc, ref) ?? undefined;
	const t = v?.trim() ?? "";
	if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return 1;
	const u = Number(t);
	return Number.isFinite(u) && u > 0 ? u : 1;
}

export function pagePoint(page: PdfPageInfo, userUnit = 1): (x: number, y: number) => [number, number] {
	const { x: bx, y: by, w, h } = page.box;
	const { flipHeight } = turnOf(page);
	return (x, y) => {
		const u = x / userUnit;
		const v = flipHeight - y / userUnit;
		switch (page.rotate) {
			case 90:
				return [-v + w + bx, u + by];
			case 180:
				return [-u + w + bx, -v + h + by];
			case 270:
				return [v + bx, -u + h + by];
			default:
				return [u + bx, v + by];
		}
	};
}

function turnOf(page: PdfPageInfo): { cm: string | null; flipHeight: number } {
	const { x, y, w, h } = page.box;
	switch (page.rotate) {
		case 90:
			return { cm: `0 1 -1 0 ${pdfNum(w + x)} ${pdfNum(y)}`, flipHeight: w };
		case 180:
			return { cm: `-1 0 0 -1 ${pdfNum(w + x)} ${pdfNum(h + y)}`, flipHeight: h };
		case 270:
			return { cm: `0 -1 1 0 ${pdfNum(x)} ${pdfNum(h + y)}`, flipHeight: w };
		default:
			return {
				cm: x === 0 && y === 0 ? null : `1 0 0 1 ${pdfNum(x)} ${pdfNum(y)}`,
				flipHeight: h,
			};
	}
}

function streamObject(body: string): string {
	return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
}

function runsOf(sorted: readonly number[]): number[][] {
	const runs: number[][] = [];
	for (const n of sorted) {
		const last = runs[runs.length - 1];
		if (last !== undefined && last[last.length - 1] === n - 1) last.push(n);
		else runs.push([n]);
	}
	return runs;
}

export function flattenedPdfPath(path: string): string {
	return `${path.replace(/\.pdf$/i, "")}.flattened.pdf`;
}

function autoColours(strokes: readonly InkStroke[], doc: PdfDoc, page: PdfPageInfo, userUnit: number): InkStroke[] {
	if (!strokes.some((s) => s.tool !== "highlighter")) return [...strokes];
	const tone = pageTone(doc, page);
	const toPage = pagePoint(page, userUnit);
	const onGrey = (color: string, grey: number): string => {
		const two = grey.toString(16).padStart(2, "0");
		return flattenAutoInkColor(color, `#${two}${two}${two}`, "pen");
	};
	return strokes.map((s) => {
		if (s.tool === "highlighter") return s;
		const paper = tone === null ? 255 : toneUnder(tone, s.points.map((p) => toPage(p.x, p.y)));
		const stored = normalizeInkColor(s.tool, s.color);
		const color = onGrey(stored, Math.ceil(paper));
		return color === stored || onGrey(stored, Math.floor(paper)) === stored ? s : { ...s, color };
	});
}

interface Placed {
	name: string;
	resources: string | null;
}

export function appendInkToPdf(
	original: Uint8Array,
	strokes: readonly InkStroke[],
	assumption: PdfPageAssumption = "darken"
): AppendResult {
	const read = readPdf(original);
	if (!read.ok) return read;
	const doc = read.value;
	const list = pdfPages(doc);
	if (!list.ok) return list;
	const pages = list.value;

	const byPage = new Map<number, InkStroke[]>();
	for (const s of strokes) {
		if (s.page === undefined || s.points.length === 0) continue;
		const at = byPage.get(s.page);
		if (at === undefined) byPage.set(s.page, [s]);
		else at.push(s);
	}
	let leftOut = 0;
	for (const [index, on] of byPage) {
		if (!Number.isInteger(index) || index < 1) {
			return {
				ok: false,
				reason: tl("the ink names page {index}, and this document has {length}", { index, length: pages.length }),
			};
		}
		if (index > pages.length) {
			leftOut += on.length;
			byPage.delete(index);
		}
	}
	if (byPage.size === 0) return { ok: true, bytes: original, leftOut };

	const objects = new Map<number, string>();
	let next = doc.size;
	for (const n of doc.offsets.keys()) next = Math.max(next, n + 1);
	for (const n of doc.packed.keys()) next = Math.max(next, n + 1);
	const add = (body: string): number => {
		const n = next++;
		objects.set(n, body);
		return n;
	};

	let gsNum = 0;
	let openNum = 0;
	let closeNum = 0;
	const placedAt = new Map<string, Placed>();

	const guards = (): void => {
		if (openNum !== 0) return;
		openNum = add(streamObject("q"));
		closeNum = add(streamObject("Q"));
	};

	const freeName = (taken: ReadonlySet<string>, base = GS_BASE): string => {
		if (!taken.has(`/${base}`)) return base;
		for (let i = 1; ; i++) if (!taken.has(`/${base}${i}`)) return `${base}${i}`;
	};

	const dictAt = (value: string | undefined): string | null | undefined => {
		if (value === undefined) return undefined;
		const ref = asRef(value);
		const dict = ref === null ? value : objectBody(doc, ref);
		return dict !== null && dict.startsWith("<<") ? dict : null;
	};

	const levelAt = (value: string): string | null | undefined => {
		const ref = asRef(value);
		if (ref === null) return value.startsWith("<<") ? value : undefined;
		if (!doc.offsets.has(ref) && !doc.packed.has(ref)) return undefined;
		const body = objectBody(doc, ref);
		if (body === null) return null;
		return body.startsWith("<<") ? body : undefined;
	};

	let multiplyNum = 0;
	let plainNum = 0;

	const highlightGroup = (
		page: PdfPageInfo,
		fills: string,
		cm: string | null,
		flipHeight: number,
		multiply: boolean
	): { draw: string; resources: string } | { reason: string } | { wash: true } => {
		const res = page.resources === null ? "<< >>" : dictAt(page.resources);
		if (res == null) return { reason: tl("page {index} has resources this writer cannot read", { index: page.index }) };
		const entries = dictEntries(res);
		const own = (key: string): string | null | undefined => dictAt(entries.get(key));
		let states = own("/ExtGState");
		if (states === null) return { reason: tl("page {index} has a graphics state this writer cannot read", { index: page.index }) };
		const washFits = states !== undefined;
		let forms = own("/XObject");
		if (forms === null) return { wash: true };
		const fromAbove = (key: string): string | null | undefined | false => {
			for (const level of page.above ?? []) {
				const dict = levelAt(level);
				if (dict === null) return false;
				if (dict === undefined) continue;
				const value = dictEntries(dict).get(key);
				if (value !== undefined) return dictAt(value);
			}
			return undefined;
		};
		if (states === undefined) {
			const up = fromAbove("/ExtGState");
			if (up === false) return { reason: tl("page {index} has resources this writer cannot read", { index: page.index }) };
			if (up === null) return { reason: tl("page {index} has a graphics state this writer cannot read", { index: page.index }) };
			states = up;
		}
		if (forms === undefined) {
			const up = fromAbove("/XObject");
			if (up === false) return washFits ? { wash: true } : { reason: tl("page {index} has resources this writer cannot read", { index: page.index }) };
			if (up === null) return { wash: true };
			forms = up;
		}

		const alpha = `/ca ${pdfNum(HIGHLIGHTER_ALPHA)} /CA ${pdfNum(HIGHLIGHTER_ALPHA)}`;
		if (multiply && multiplyNum === 0) multiplyNum = add(`<< /Type /ExtGState ${alpha} /BM /Multiply >>`);
		if (!multiply && plainNum === 0) plainNum = add(`<< /Type /ExtGState ${alpha} >>`);
		const stateNum = multiply ? multiplyNum : plainNum;
		const { x, y, w, h } = page.box;
		const down = (v: number): string => pdfNum(Math.floor(v * 100) / 100);
		const up = (v: number): string => pdfNum(Math.ceil(v * 100) / 100);
		const inner = `q 1 0 0 -1 0 ${pdfNum(flipHeight)} cm ${fills}Q`;
		const body = cm === null ? inner : `q ${cm} cm ${inner} Q`;
		const groupNum = add(
			`<< /Type /XObject /Subtype /Form /BBox [${down(x)} ${down(y)} ${up(x + w)} ${up(y + h)}] ` +
				`/Group << /S /Transparency /I true >> /Resources << >> /Length ${body.length} >>\n` +
				`stream\n${body}\nendstream`
		);

		const stateName = freeName(new Set(dictEntries(states ?? "<< >>").keys()));
		const groupName = freeName(new Set(dictEntries(forms ?? "<< >>").keys()), GROUP_BASE);
		const resources = setEntries(
			res,
			new Map([
				["/ExtGState", setEntries(states ?? "<< >>", new Map([[`/${stateName}`, `${stateNum} 0 R`]]))],
				["/XObject", setEntries(forms ?? "<< >>", new Map([[`/${groupName}`, `${groupNum} 0 R`]]))],
			])
		);
		return { draw: `q /${stateName} gs /${groupName} Do Q`, resources };
	};

	const placeAlpha = (page: PdfPageInfo): Placed | { reason: string } => {
		if (gsNum === 0) {
			gsNum = add(
				`<< /Type /ExtGState /ca ${pdfNum(HIGHLIGHTER_ALPHA)} /CA ${pdfNum(HIGHLIGHTER_ALPHA)} >>`
			);
		}
		const gsRef = `${gsNum} 0 R`;
		if (page.resources === null) {
			return { name: GS_BASE, resources: `<< /ExtGState << /${GS_BASE} ${gsRef} >> >>` };
		}
		const resRef = asRef(page.resources);
		const resDict = resRef === null ? page.resources : objectBody(doc, resRef);
		if (resDict === null || !resDict.startsWith("<<")) {
			return { reason: tl("page {index} has resources this writer cannot read", { index: page.index }) };
		}
		const site = resRef === null ? `page:${page.num}` : `object:${resRef}`;
		const done = placedAt.get(site);
		if (done !== undefined) return done;

		const gsEntry = dictEntries(resDict).get("/ExtGState");
		const gsEntryRef = asRef(gsEntry);
		const gsDict = gsEntry === undefined ? null : gsEntryRef === null ? gsEntry : objectBody(doc, gsEntryRef);
		if (gsEntry !== undefined && (gsDict === null || !gsDict.startsWith("<<"))) {
			return { reason: tl("page {index} has a graphics state this writer cannot read", { index: page.index }) };
		}
		const name = gsDict === null ? GS_BASE : freeName(new Set(dictEntries(gsDict).keys()));
		const merged =
			gsDict === null
				? `<< /${name} ${gsRef} >>`
				: setEntries(gsDict, new Map([[`/${name}`, gsRef]]));

		let placed: Placed;
		if (gsEntryRef !== null) {
			objects.set(gsEntryRef, merged);
			placed = { name, resources: null };
		} else {
			const res = setEntries(resDict, new Map([["/ExtGState", merged]]));
			if (resRef === null) {
				placed = { name, resources: res };
			} else {
				objects.set(resRef, res);
				placed = { name, resources: null };
			}
		}
		placedAt.set(site, placed);
		return placed;
	};

	const contentsArray = (had: string | undefined, ink: number): string => {
		if (had === undefined) return `[${ink} 0 R]`;
		guards();
		const ref = asRef(had);
		const target = ref === null ? had : (objectBody(doc, ref) ?? had);
		const list = target.startsWith("[") ? target.slice(1, -1).trim() : had;
		const gap = /%[^\r\n]*$/.test(list) ? "\n" : " ";
		return `[${openNum} 0 R ${list}${gap}${closeNum} 0 R ${ink} 0 R]`;
	};

	for (const page of pages) {
		const stored = byPage.get(page.index);
		if (stored === undefined) continue;
		const userUnit = userUnitOf(doc, page);
		const { cm, flipHeight } = pageMatrix(page, userUnit);
		const on = assumption === "auto" ? autoColours(stored, doc, page, userUnit) : stored;
		const destination = assumption === "auto" ? null : pdfPageDestination(assumption);
		const highlighted = on.some((s) => s.tool === "highlighter");
		const lightPage = assumption !== "lighten" && highlighted && pageShade(doc, page) === "light";
		const fills = highlighted ? highlightFills(on, destination, true) : "";
		const pen = on.filter((s) => s.tool !== "highlighter");
		const group = fills === "" ? null : highlightGroup(page, fills, cm, flipHeight, lightPage);
		if (group !== null && "reason" in group) return { ok: false, reason: group.reason };
		let resources: string | null = null;
		let stream: string;
		if (group !== null && "draw" in group) {
			resources = group.resources;
			const ink = pen.length === 0 ? "" : inkPdfContent(pen, flipHeight, "GSa", destination, true);
			stream = ink === "" ? group.draw : `${group.draw} ${cm === null ? ink : `q ${cm} cm ${ink} Q`}`;
		} else {
			let gsName = "GSa";
			if (group !== null) {
				const placed = placeAlpha(page);
				if ("reason" in placed) return { ok: false, reason: placed.reason };
				gsName = placed.name;
				resources = placed.resources;
			}
			const inner = inkPdfContent(group === null ? pen : on, flipHeight, gsName, destination, true);
			stream = cm === null ? inner : `q ${cm} cm ${inner} Q`;
		}
		const contentNum = add(streamObject(stream));

		const body = objectBody(doc, page.num);
		if (body === null) return { ok: false, reason: tl("page {index} could not be read back", { index: page.index }) };
		const changes = new Map<string, string>([
			["/Contents", contentsArray(dictEntries(body).get("/Contents"), contentNum)],
		]);
		if (resources !== null) changes.set("/Resources", resources);
		objects.set(page.num, setEntries(body, changes));
	}

	const numbers = [...objects.keys()].sort((a, b) => a - b);
	let tail = original[original.length - 1] === 0x0a ? "" : "\n";
	const base = original.length;
	const offsets = new Map<number, number>();
	for (const n of numbers) {
		offsets.set(n, base + tail.length);
		tail += `${n} 0 obj\n${objects.get(n)!}\nendobj\n`;
	}
	const startxref = base + tail.length;
	const index = (rows: readonly number[]): string =>
		runsOf(rows)
			.map((run) => `${run[0]} ${run.length}`)
			.join(" ");
	const id = doc.trailerId === null ? "" : `/ID ${doc.trailerId} `;
	const info = doc.infoRef === null ? "" : `/Info ${doc.infoRef} `;

	if (doc.streamed) {
		const self = next++;
		offsets.set(self, startxref);
		const rows = [...numbers, self];
		let table = "";
		for (const n of rows) {
			const at = offsets.get(n)!;
			table += String.fromCharCode(
				1,
				(at >>> 24) & 0xff,
				(at >>> 16) & 0xff,
				(at >>> 8) & 0xff,
				at & 0xff,
				0,
				0
			);
		}
		tail +=
			`${self} 0 obj\n<< /Type /XRef /Size ${self + 1} ` +
			`/Root ${doc.rootNum} 0 R ${id}${info}/Prev ${doc.startxref} /W [1 4 2] ` +
			`/Index [${index(rows)}] /Length ${table.length} >>\n` +
			`stream\n${table}\nendstream\nendobj\n`;
	} else {
		const size = Math.max(doc.size, (numbers[numbers.length - 1] ?? 0) + 1);
		tail += "xref\n";
		for (const run of runsOf(numbers)) {
			tail += `${run[0]} ${run.length}\n`;
			for (const n of run) tail += `${String(offsets.get(n)!).padStart(10, "0")} 00000 n \n`;
		}
		tail +=
			`trailer\n<< /Size ${size} /Root ${doc.rootNum} 0 R ${id}${info}` +
			`/Prev ${doc.startxref} >>\n`;
	}
	tail += `startxref\n${startxref}\n%%EOF\n`;

	const extra = bytesOf(tail);
	const out = new Uint8Array(base + extra.length);
	out.set(original, 0);
	out.set(extra, base);
	return { ok: true, bytes: out, leftOut };
}
