import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageStore } from "./PageStore";
import { FakeAdapter } from "./FakeAdapter";
import { InlineInkStore } from "../inline/InlineInkStore";
import { PdfInkStore } from "../pdf/PdfInkStore";
import { packPointsV2, parsePage } from "../model/PageData";
import type { InkPoint, InkStroke } from "../ink/Stroke";

const PAGE_ID = "partial-sidecar-page";
const PATH = `.handwriting/${PAGE_ID}.json`;

const P1: InkPoint = { x: 10, y: 20, pressure: 0.5, t: 0 };
const P2: InkPoint = { x: 30, y: 40, pressure: 0.5, t: 8 };
const P3: InkPoint = { x: 50, y: 60, pressure: 0.5, t: 16 };

type Raw = Record<string, unknown>;

const V1_OK: Raw = { pts: [10, 20, 0.5, 0, 30, 40, 0.5, 8] };
const V1_PARTIAL: Raw = { pts: [10, 20, 0.5, 0, "30", 40, 0.5, 8] };
const V1_RAGGED: Raw = { pts: [10, 20, 0.5, 0, 30, 40] };
const V1_WHOLE: Raw = { pts: ["10", "20", 0.5, 0, "30", "40", 0.5, 8] };

const V2_OK: Raw = { ptsd: packPointsV2([P1, P2]) };
const V2_PARTIAL: Raw = { ptsd: corruptedDelta() };
const V2_WHOLE: Raw = { ptsd: ["a", "b", "c", "d"] };

const LEGACY_OK: Raw = { points: [P1, P2] };
const LEGACY_PARTIAL: Raw = { points: [P1, { x: "30", y: 40, pressure: 0.5, t: 8 }] };
const LEGACY_WHOLE: Raw = { points: [{ x: 1e8, y: 1e8, pressure: 0.5, t: 0 }] };

function corruptedDelta(): unknown[] {
	const flat: unknown[] = packPointsV2([P1, P2, P3]);
	flat[4] = "junk";
	return flat;
}

function rawStroke(id: string | null, payload: Raw, pdf: boolean): Raw {
	return {
		...(id === null ? {} : { id }),
		tool: "pen",
		color: "#4b7bec",
		width: 2,
		createdAt: 1,
		...(pdf ? { page: 1 } : {}),
		...payload,
	};
}

function sidecar(
	surface: "inline" | "pdf",
	strokes: Raw[],
	version = 1,
	extra: Raw = {}
): string {
	return JSON.stringify({
		schemaVersion: version,
		pageId: PAGE_ID,
		surface,
		textBoxes: [],
		images: [],
		strokes,
		...extra,
	});
}

function keptPlus(
	surface: "inline" | "pdf",
	payload: Raw,
	{ id = "recoverable", version = 1 }: { id?: string | null; version?: number } = {}
): string {
	const pdf = surface === "pdf";
	const ok = version >= 2 ? V2_OK : V1_OK;
	return sidecar(
		surface,
		[rawStroke("kept", ok, pdf), rawStroke(id, payload, pdf)],
		version
	);
}

function committed(id: string, pdf: boolean): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2,
		createdAt: 1,
		points: [P1, P2],
		bbox: { x: 6, y: 16, width: 28, height: 28 },
		...(pdf ? { page: 1 } : {}),
	};
}

interface Observation {
	damaged: boolean;
	problem: string | undefined;
	decodedIds: string[] | undefined;
	notices: string[];
	retainedCopies: string[];
	originalUnchanged: boolean;
	writeAttempts: number;
	reopenedIds: string[] | undefined;
	files: string[];
}

async function driveStores(
	surface: "inline" | "pdf",
	original: string
): Promise<Observation> {
	const adapter = new FakeAdapter();
	const disk = new PageStore({ vault: { adapter } });
	const notices: string[] = [];
	adapter.externalWrite(PATH, original);

	const parsed = await disk.load(PAGE_ID);
	if (surface === "inline") {
		const ink = new InlineInkStore();
		ink.attachHost({
			readPageId: () => PAGE_ID,
			claimId: async (_p, pageId) => ({ pageId }),
			loadSidecar: (pageId) => disk.load(pageId),
			scheduleSidecar: (pageId, data) => disk.schedule(pageId, data),
			notify: (message) => notices.push(message),
		});
		await ink.ensureLoaded("note.md");
		ink.commit("note.md", committed("new", false));
		await ink.settle();
	} else {
		const ink = new PdfInkStore();
		ink.attachHost({
			load: (pageId) => disk.load(pageId),
			schedule: (pageId, data) => disk.schedule(pageId, data),
			notice: (message) => notices.push(message),
		});
		await ink.ensureLoaded(PAGE_ID);
		ink.commit(PAGE_ID, committed("new", true));
	}
	await disk.flush();

	const reopened = await new PageStore({ vault: { adapter } }).load(PAGE_ID);
	return {
		damaged: !!parsed?.damaged,
		problem: parsed?.problem,
		decodedIds: parsed?.data.strokes.map((s) => s.id),
		notices,
		retainedCopies: [...adapter.files].filter(([, t]) => t === original).map(([p]) => p),
		originalUnchanged: adapter.files.get(PATH) === original,
		writeAttempts: adapter.writeAttempts,
		reopenedIds: reopened?.data.strokes.map((s) => s.id),
		files: [...adapter.files.keys()],
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("a partly decodable sidecar keeps its source bytes", () => {
	const surfaces = ["inline", "pdf"] as const;

	it.each(surfaces)(
		"%s: a stroke with no id must not cost the file its source bytes",
		async (surface) => {
			const got = await driveStores(surface, keptPlus(surface, V1_OK, { id: null }));
			expect(
				got.retainedCopies.length,
				"original partial sidecar retained live or as recovery copy"
			).toBeGreaterThan(0);
			expect(got.originalUnchanged).toBe(true);
			expect(got.damaged).toBe(true);
			expect(got.notices.length).toBeGreaterThan(0);
			expect(got.writeAttempts).toBe(0);
			expect(got.decodedIds).toEqual(["kept"]);
		}
	);

	it.each(surfaces)(
		"%s: a stroke that loses only some of its samples is the same loss",
		async (surface) => {
			const got = await driveStores(surface, keptPlus(surface, V1_RAGGED));
			expect(
				got.retainedCopies.length,
				"original partial sidecar retained live or as recovery copy"
			).toBeGreaterThan(0);
			expect(got.originalUnchanged).toBe(true);
			expect(got.damaged).toBe(true);
			expect(got.notices.length).toBeGreaterThan(0);
			expect(got.writeAttempts).toBe(0);
			expect(got.decodedIds).toEqual(["kept", "recoverable"]);
		}
	);

	it.each(surfaces)("%s control: a valid file still saves and reopens whole", async (surface) => {
		const got = await driveStores(surface, keptPlus(surface, V1_OK));
		expect(got.damaged).toBe(false);
		expect(got.originalUnchanged).toBe(false);
		expect(got.reopenedIds).toEqual(["kept", "recoverable", "new"]);
		expect(got.notices).toEqual([]);
	});

	it.each(surfaces)("%s control: an empty valid page is still writable", async (surface) => {
		const got = await driveStores(surface, sidecar(surface, []));
		expect(got.damaged).toBe(false);
		expect(got.reopenedIds).toEqual(["new"]);
		expect(got.notices).toEqual([]);
	});

	it.each(surfaces)("%s control: syntax damage stays locked, bytes intact", async (surface) => {
		const got = await driveStores(surface, '{"strokes":[');
		expect(got.damaged).toBe(true);
		expect(got.originalUnchanged).toBe(true);
		expect(got.notices.length).toBeGreaterThan(0);
	});

	it.each(surfaces)("%s control: a future schema stays locked, bytes intact", async (surface) => {
		const got = await driveStores(surface, keptPlus(surface, V1_OK, { version: 999 }));
		expect(got.originalUnchanged).toBe(true);
		expect(got.notices.length).toBeGreaterThan(0);
	});
});

describe("every lossy decode shape is reported, in every point format", () => {
	const lossy: [string, Raw, string[]][] = [
		["v1 packed, one sample of two rejected", V1_PARTIAL, ["kept", "recoverable"]],
		["v1 packed, an incomplete trailing tuple", V1_RAGGED, ["kept", "recoverable"]],
		["v1 packed, nonempty and wholly unreadable", V1_WHOLE, ["kept"]],
		["v2 deltas, one quadruple of three corrupt", V2_PARTIAL, ["kept", "recoverable"]],
		["v2 deltas, nonempty and wholly unreadable", V2_WHOLE, ["kept"]],
		["legacy objects, one point of two rejected", LEGACY_PARTIAL, ["kept", "recoverable"]],
		["legacy objects, nonempty and wholly out of range", LEGACY_WHOLE, ["kept"]],
	];

	it.each(lossy)("%s is damage, and the readable sibling survives", (_name, payload, ids) => {
		const version = "ptsd" in payload ? 2 : 1;
		const r = parsePage(keptPlus("inline", payload, { version }), PAGE_ID);
		expect(r.damaged).toBe(true);
		expect(r.problem).toBeTruthy();
		expect(r.data.strokes.map((s) => s.id)).toEqual(ids);
	});

	it("a missing stroke id is damage", () => {
		const r = parsePage(keptPlus("inline", V1_OK, { id: null }), PAGE_ID);
		expect(r.damaged).toBe(true);
		expect(r.data.strokes.map((s) => s.id)).toEqual(["kept"]);
	});

	it("an unusable stroke id is damage", () => {
		const r = parsePage(keptPlus("inline", V1_OK, { id: "../escape" }), PAGE_ID);
		expect(r.damaged).toBe(true);
		expect(r.data.strokes.map((s) => s.id)).toEqual(["kept"]);
	});

	it("a partial loss keeps the samples that did decode", () => {
		const r = parsePage(keptPlus("inline", V1_PARTIAL), PAGE_ID);
		expect(r.data.strokes[1]!.points.map((p) => p.x)).toEqual([10]);
	});

	it("the diagnostic carries no ink coordinates", () => {
		const r = parsePage(keptPlus("inline", V1_PARTIAL), PAGE_ID);
		expect(r.problem).not.toMatch(/\d{2,}/);
	});
});

describe("normalisation is not damage", () => {
	it.each([
		["v1 packed", V1_OK, 1],
		["v2 deltas", V2_OK, 2],
		["legacy objects", LEGACY_OK, 1],
	] as [string, Raw, number][])("%s: a fully readable file is clean", (_n, payload, version) => {
		const r = parsePage(keptPlus("inline", payload, { version }), PAGE_ID);
		expect(r.damaged).toBeFalsy();
		expect(r.recovered).toBe(false);
		expect(r.data.strokes.map((s) => s.id)).toEqual(["kept", "recoverable"]);
	});

	it("absent optional pressure/time fields keep their harmless defaults", () => {
		const json = sidecar("inline", [
			{ id: "sparse", points: [{ x: 10, y: 20 }, { x: 30, y: 40 }] },
		]);
		const r = parsePage(json, PAGE_ID);
		expect(r.damaged).toBeFalsy();
		expect(r.data.strokes[0]!.points).toEqual([
			{ x: 10, y: 20, pressure: 0.5, t: 0 },
			{ x: 30, y: 40, pressure: 0.5, t: 0 },
		]);
	});

	it("absent optional style fields keep their harmless defaults", () => {
		const json = sidecar("inline", [{ id: "bare", ...LEGACY_OK }]);
		const r = parsePage(json, PAGE_ID);
		expect(r.damaged).toBeFalsy();
		expect(r.data.strokes[0]!.tool).toBe("pen");
		expect(r.data.strokes[0]!.width).toBe(2.2);
		expect(r.data.strokes[0]!.color).toBe("#4b7bec");
	});

	it("an absurd stroke width is normalised, not damaged", () => {
		const json = sidecar("inline", [{ id: "wide", width: 1e9, ...LEGACY_OK }]);
		const r = parsePage(json, PAGE_ID);
		expect(r.damaged).toBeFalsy();
		expect(r.data.strokes[0]!.width).toBe(2.2);
	});

	it("unknown top-level and per-object fields round-trip without a damage verdict", () => {
		const json = sidecar(
			"inline",
			[{ id: "kept", ...V1_OK, futureField: { nested: true } }],
			1,
			{ futureTop: "keep me" }
		);
		const r = parsePage(json, PAGE_ID);
		expect(r.damaged).toBeFalsy();
		expect(r.data.unknownTop.futureTop).toBe("keep me");
		expect(r.data.unknownByObject["kept"]).toEqual({ futureField: { nested: true } });
	});

	it("an empty page and an empty stroke list are clean", () => {
		expect(parsePage(sidecar("inline", []), PAGE_ID).damaged).toBeFalsy();
		expect(parsePage(sidecar("inline", [{ id: "s", pts: [] }]), PAGE_ID).damaged).toBeFalsy();
	});

	it("a future schema keeps its own refusal semantics rather than becoming damage", () => {
		const r = parsePage(keptPlus("inline", V1_WHOLE, { version: 999 }), PAGE_ID);
		expect(r.futureVersion).toBe(999);
		expect(r.damaged).toBeFalsy();
	});

	it("a syntax error is still damage with a placeholder page", () => {
		const r = parsePage('{"strokes":[', PAGE_ID);
		expect(r.damaged).toBe(true);
		expect(r.recovered).toBe(true);
		expect(r.data.strokes).toEqual([]);
	});
});

describe("existing recovery paths still behave", () => {
	it("a complete .tmp is promoted over a lossy live file, which is kept", async () => {
		const adapter = new FakeAdapter();
		const lossy = keptPlus("inline", V1_OK, { id: null });
		adapter.externalWrite(PATH, lossy);
		adapter.externalWrite(`${PATH}.tmp`, keptPlus("inline", V1_OK));

		const result = await new PageStore({ vault: { adapter } }).load(PAGE_ID);
		expect(result?.damaged).toBeFalsy();
		expect(result?.data.strokes.map((s) => s.id)).toEqual(["kept", "recoverable"]);
		expect([...adapter.files.values()]).toContain(lossy);
		expect(result?.damagedKeptAs).toBeTruthy();
	});

	it("repairing the file lifts the inline lock through the existing reopen", async () => {
		const adapter = new FakeAdapter();
		const disk = new PageStore({ vault: { adapter } });
		const notices: string[] = [];
		adapter.externalWrite(PATH, keptPlus("inline", V1_OK, { id: null }));

		const ink = new InlineInkStore();
		ink.attachHost({
			readPageId: () => PAGE_ID,
			claimId: async (_p, pageId) => ({ pageId }),
			loadSidecar: (pageId) => disk.load(pageId),
			scheduleSidecar: (pageId, data) => disk.schedule(pageId, data),
			notify: (message) => notices.push(message),
		});
		await ink.ensureLoaded("note.md");
		expect(ink.isDamagedLocked("note.md")).toBe(true);

		adapter.externalWrite(PATH, keptPlus("inline", V1_OK));
		await ink.ensureLoaded("note.md");
		expect(ink.isDamagedLocked("note.md")).toBe(false);
		expect(parsePage(adapter.files.get(PATH)!, PAGE_ID).damaged).toBeFalsy();
	});
});

describe("box and image decode loss is damage too", () => {
	const BOX_OK: Raw = { id: "box-kept", x: 10, y: 20, width: 320, z: 0 };
	const IMAGE_OK: Raw = { id: "img-kept", x: 10, y: 20, width: 320, height: 240, z: 0 };

	function withEntries(
		key: "textBoxes" | "images",
		entries: unknown[],
		surface: "inline" | "pdf" = "inline"
	): string {
		return sidecar(surface, [rawStroke("kept", V1_OK, surface === "pdf")], 1, {
			[key]: entries,
		});
	}

	const dropped: [string, "textBoxes" | "images", unknown][] = [
		["a text box that is not an object", "textBoxes", null],
		["a text box with an unusable id", "textBoxes", { id: "../escape", x: 10, y: 20 }],
		["a text box with an out-of-range coordinate", "textBoxes", { id: "box-bad", x: 1e8, y: 20 }],
		["an image that is not an object", "images", null],
		["an image with an unusable id", "images", { id: "../escape", x: 10, y: 20 }],
		["an image with an unreadable coordinate", "images", { id: "img-bad", x: "10", y: 20 }],
	];

	it.each(dropped)("%s is damage, and the valid sibling survives", (_name, key, bad) => {
		const ok = key === "textBoxes" ? BOX_OK : IMAGE_OK;
		const keptId = key === "textBoxes" ? "box-kept" : "img-kept";
		const r = parsePage(withEntries(key, [ok, bad]), PAGE_ID);
		expect(r.damaged).toBe(true);
		expect(r.problem).toBeTruthy();
		const survivors = key === "textBoxes" ? r.data.textBoxes : r.data.images;
		expect(survivors.map((e) => e.id)).toEqual([keptId]);
		expect(r.data.strokes.map((s) => s.id)).toEqual(["kept"]);
	});

	it("the box and image diagnostic carries no ink coordinates", () => {
		const r = parsePage(
			sidecar("inline", [rawStroke("kept", V1_OK, false)], 1, {
				textBoxes: [BOX_OK, { id: "box-bad", x: 1e8, y: 20 }],
				images: [IMAGE_OK, null],
			}),
			PAGE_ID
		);
		expect(r.problem).not.toMatch(/\d{2,}/);
	});

	it("a page whose boxes and images all decode is not damage", () => {
		const r = parsePage(
			sidecar("inline", [rawStroke("kept", V1_OK, false)], 1, {
				textBoxes: [BOX_OK],
				images: [IMAGE_OK],
			}),
			PAGE_ID
		);
		expect(r.damaged).toBeUndefined();
		expect(r.data.textBoxes.map((b) => b.id)).toEqual(["box-kept"]);
		expect(r.data.images.map((im) => im.id)).toEqual(["img-kept"]);
	});

	it("a sidecar carrying no box or image arrays at all is not damage", () => {
		const r = parsePage(
			JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes: [] }),
			PAGE_ID
		);
		expect(r.damaged).toBeUndefined();
	});

	it.each(["inline", "pdf"] as const)(
		"%s: a partly undecodable image must not cost the file its source bytes",
		async (surface) => {
			const got = await driveStores(surface, withEntries("images", [IMAGE_OK, null], surface));
			expect(got.damaged).toBe(true);
			expect(got.originalUnchanged).toBe(true);
			expect(got.writeAttempts).toBe(0);
			expect(got.notices.length).toBeGreaterThan(0);
			expect(got.decodedIds).toEqual(["kept"]);
		}
	);

	it.each(["inline", "pdf"] as const)(
		"%s: a partly undecodable text box must not cost the file its source bytes",
		async (surface) => {
			const got = await driveStores(
				surface,
				withEntries("textBoxes", [BOX_OK, { id: "../escape", x: 10, y: 20 }], surface)
			);
			expect(got.damaged).toBe(true);
			expect(got.originalUnchanged).toBe(true);
			expect(got.writeAttempts).toBe(0);
		}
	);
});

describe("a collection the file HAS but cannot be read is damage", () => {
	const keys = ["strokes", "textBoxes", "images"] as const;

	const unreadable: [string, unknown][] = [
		["null", null],
		["a plain object", {}],
		["an array-like object with content", { 0: { id: "a", x: 1, y: 2 }, length: 1 }],
		["a string", "[]"],
	];

	for (const key of keys) {
		it.each(unreadable)(`${key} as %s is damage`, (_shape, value) => {
			const r = parsePage(sidecar("inline", [], 1, { [key]: value }), PAGE_ID);
			expect(r.damaged).toBe(true);
			expect(r.problem).toBeTruthy();
		});
	}

	it.each(keys)("%s ABSENT is not damage - that is an ordinary older sidecar", (key) => {
		const raw = JSON.parse(sidecar("inline", [])) as Record<string, unknown>;
		delete raw[key];
		const r = parsePage(JSON.stringify(raw), PAGE_ID);
		expect(r.damaged).toBeUndefined();
	});

	it("the diagnostic still carries no ink coordinates", () => {
		const r = parsePage(sidecar("inline", [], 1, { strokes: {}, images: null }), PAGE_ID);
		expect(r.problem).not.toMatch(/\d{2,}/);
	});

	it.each(["inline", "pdf"] as const)(
		"%s: a sidecar whose strokes key is not a list must not be overwritten",
		async (surface) => {
			const got = await driveStores(surface, sidecar(surface, [], 1, { strokes: {} }));
			expect(got.damaged).toBe(true);
			expect(got.originalUnchanged).toBe(true);
			expect(got.writeAttempts).toBe(0);
			expect(got.notices.length).toBeGreaterThan(0);
		}
	);

	it("an incoming revision whose strokes key is not a list is refused as unclean", async () => {
		const adapter = new FakeAdapter();
		const store = new PageStore({ vault: { adapter } });
		adapter.externalWrite(PATH, sidecar("inline", [], 1, { strokes: {} }));
		const outgoing = parsePage(sidecar("inline", []), PAGE_ID).data;
		const prep = await store.prepareExternalAdoption(PAGE_ID, outgoing);
		expect(prep.kind).toBe("unavailable");
	});
});

describe("a stroke entry that is not an object", () => {
	it("is damage, and its readable sibling survives", () => {
		const raw = JSON.parse(sidecar("inline", [rawStroke("kept", V1_OK, false)])) as Record<
			string,
			unknown
		>;
		(raw.strokes as unknown[]).push(null);
		const r = parsePage(JSON.stringify(raw), PAGE_ID);
		expect(r.damaged).toBe(true);
		expect(r.data.strokes.map((s) => s.id)).toEqual(["kept"]);
	});
});
