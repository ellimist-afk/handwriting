import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import { BEHIND_PAGE } from "./noteImageBehindRig";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

const PAGE_MORE = String.raw`
import { undoDepth } from "@codemirror/commands";
import { setRegularNoteZoomEnabled } from "../../src/inline/InkOverlay";
import { mouseInkEnabled, setMouseInk } from "../../src/inline/MouseInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { penInkEnabled } from "../../src/inline/PenInk";
import { togglePenInput } from "../../src/inline/PenCommand";
import { setRetiredCommandAction } from "../../src/CommandPaletteSplit";
import { instances, refreshAllStrips } from "../../src/inline/InkOverlayRegistry";
import { attachButtonPoint, handlePoints } from "../../src/inline/LassoTransform";
import { typingEverywhere } from "../../src/images/NoteImageInput";
import { imageFrame } from "../../src/images/NoteImageLayer";
markPenHardwareSeen();
const keyboardOrPen = () => togglePenInput({ afterFlip: (on) => { if (!on) typingEverywhere(instances); refreshAllStrips(); } });
setRetiredCommandAction("handwriting:pen-ink-toggle", keyboardOrPen);
const rigs = new Map(), notes = new Map(), board = { held: null, gate: null, open: null, texts: 0 };
inlineInk.attachHost({
	readPageId: (p) => ids.get(p) ?? null,
	claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: (key) => store.load(key),
	scheduleSidecar: (key, page) => store.schedule(key, page),
	scheduleSidecarNow: (key, page) => store.saveNow(key, page),
	watchInlineSave: (page, life) => store.watchInlineSave(page, life),
	sidecarLanded: (page) => store.hasLanded(page),
	hasQueuedWrite: (key) => store.hasQueuedWrite(key),
	notify: () => {},
});
app.vault.getFileByPath = (p) => notes.get(p) ?? null;
window.ClipboardItem = class { constructor(data) { this.data = data; } };
Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
	async write(items) {
		const blob = await items[0].data["image/png"];
		if (board.gate) await board.gate;
		board.held = new File([blob], "image.png", { type: blob.type });
	},
	async writeText(text) { board.held = text; },
} });
document.addEventListener("copy", (e) => { board.texts++; e.preventDefault(); });
window.addEventListener("keydown", (e) => {
	if (!e.ctrlKey || e.key !== "v") return;
	e.preventDefault();
	const data = new DataTransfer();
	if (board.held instanceof File) data.items.add(board.held); else if (board.held) data.setData("text/plain", board.held);
	(document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
});
async function turnedJpeg(w, h) {
	const c = document.createElement("canvas"); c.width = w; c.height = h;
	const g = c.getContext("2d"); g.fillStyle = "#d01010"; g.fillRect(0, 0, w / 2, h); g.fillStyle = "#1010d0"; g.fillRect(w / 2, 0, w / 2, h);
	const jpeg = new Uint8Array(await (await new Promise(r => c.toBlob(r, "image/jpeg", 0.95))).arrayBuffer());
	const tag = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
	const out = new Uint8Array(jpeg.length + tag.length + 4);
	out.set([0xff, 0xd8, 0xff, 0xe1, 0, tag.length + 2]); out.set(tag, 6); out.set(jpeg.subarray(2), 6 + tag.length);
	return out.buffer;
}
async function finePng(w, h) {
	const c = document.createElement("canvas"); c.width = w; c.height = h;
	const g = c.getContext("2d"), run = g.createLinearGradient(0, 0, w, h);
	run.addColorStop(0, "#f0e010"); run.addColorStop(1, "#1030c0"); g.fillStyle = run; g.fillRect(0, 0, w, h);
	for (let x = 0; x < w; x += 3) { g.fillStyle = "rgba(" + (x * 7) % 256 + "," + (x * 3) % 256 + ",90,0.6)"; g.fillRect(x, 0, 1, h); }
	g.clearRect(w / 4, h / 4, w / 2, h / 2); g.fillStyle = "rgba(200,30,60,0.5)"; g.fillRect(w / 3, h / 3, w / 3, h / 3);
	return (await new Promise(r => c.toBlob(r, "image/png"))).arrayBuffer();
}
async function colours(blob) {
	const bitmap = await createImageBitmap(blob), c = document.createElement("canvas"); c.width = bitmap.width; c.height = bitmap.height;
	const g = c.getContext("2d"); g.drawImage(bitmap, 0, 0);
	const at = (y) => [...g.getImageData(Math.floor(c.width / 2), Math.floor(c.height * y), 1, 1).data];
	return { dots: [c.width, c.height], top: at(0.1), foot: at(0.9) };
}
Object.assign(window.B, {
	async mountCopy(o) {
		setPenInk(true); setScrollExpansionEnabled(!!o.canvas); setRegularNoteZoomEnabled(true); setInlineTool("pen"); setMouseInk(false);
		setInlineLassoMode(false); setAutoAttach(false); setShapeSnap(false);
		const path = o.path ?? "behind.md", pageId = "5c1d2a47-0b6e-4f39-9a83-" + (path === "behind.md" ? "2e7f6c1b9d04" : "3f806d2cae15"), editor = {};
		const file = path === noteFile.path ? noteFile : Object.assign(new TFile(), { path, extension: "md", basename: path.slice(0, -3), name: path });
		notes.set(path, file);
		ids.set(path, pageId);
		const saved = emptyPage(pageId); saved.surface = "inline";
		files.set(HOME + "/" + pageId + ".json", serializePage(saved));
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-live-preview";
		pane.style.cssText = "position:absolute;left:" + (o.left ?? 0) + "px;top:20px;width:" + (o.width ?? 900) + "px;height:640px;overflow:hidden;background:#fff;color:#000";
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: o.text, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app, file, editor })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "640px" }, ".cm-scroller": { overflowY: "auto" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px", maxWidth: o.column ? o.column + "px" : "none" } })] }) });
		await settle(12);
		let overlay = null;
		for (let i = 0; i < 90 && !overlay; i++) { await frame(); overlay = overlayForActiveEditor(editor, file); }
		if (!overlay) throw new Error("no overlay for " + path);
		for (let i = 0; i < 90 && !(inlineInk.isLoaded(path) && overlay.lineAnchors?.sig); i++) await frame();
		rig = { pane, view, overlay, path, pageId, editor };
		rigs.set(path, rig);
		for (const p of o.pictures) {
			const rec = inlineInk.record(path), bytes = p.turned ? await turnedJpeg(p.dots[1], p.dots[0]) : p.fine ? await finePng(p.dots[0], p.dots[1]) : await pngBytes(p.color, p.dots[0], p.dots[1]);
			if (!insertNoteImages(inlineInk, rec.historyIdentity, store, [{ image: { id: p.id, x: p.x, y: p.y, width: p.w, height: p.h, z: 0 }, bytes }], true)) throw new Error("picture refused " + p.id);
			if (p.behind) {
				const now = inlineInk.images(path).find(i => i.id === p.id);
				if (!applyImageChange(rec, { before: [now], after: [{ ...now, z: -1 - now.z }] })) throw new Error("depth refused " + p.id);
				inlineInk.save(path);
			}
		}
		await inlineInk.settle(); await store.flush();
		overlay.updateExtent(true); overlay.scheduleRepaint(); overlay.repaintPath(path);
		for (let i = 0; i < 120 && !o.pictures.every(p => { const f = frameOf(p.id); return f && f.drawn && f.off < 1.5; }); i++) await frame();
		await settle(6);
		return [overlay.pinchScaleNow, overlay.canvasModeOn()];
	},
	use(path) { rig = rigs.get(path); },
	shown(id) {
		const r = imageFrame(rig.overlay, id).getBoundingClientRect();
		return { ...toWorld({ x: r.left, y: r.top }), mid: { x: r.left + r.width / 2, y: r.top + r.height / 2 } };
	},
	async zoomTo(k) {
		const o = rig.overlay;
		if (Math.abs(o.pinchScaleNow - k) > 1e-6 && !o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error("zoom refused " + k);
		let same = 0, was = "";
		for (let i = 0; i < 240 && same < 12; i++) { await frame(); const now = JSON.stringify([o.camera.snapshot, o.pinchScaleNow, toScreen({ x: 0, y: 0 }), !!o.pinchPreview]); same = now === was && !o.pinchPreview ? same + 1 : 0; was = now; }
		return o.pinchScaleNow;
	},
	async pictures() {
		const out = [];
		for (const i of inlineInk.images(rig.path)) {
			const a = toScreen({ x: i.x, y: i.y }), b = toScreen({ x: i.x + i.width, y: i.y + i.height }), f = frameOf(i.id), bytes = files.get(HOME + "/" + rig.pageId + "+" + i.id + ".hwi");
			out.push({ id: i.id, x: i.x, y: i.y, w: i.width, h: i.height, z: i.z, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, drawn: !!f && f.drawn && f.off < 1.5, dots: bytes ? (await colours(new Blob([bytes]))).dots : null });
		}
		return out;
	},
	async landed(want) {
		for (let i = 0; i < 400 && (inlineInk.images(rig.path).length < want || !inlineInk.images(rig.path).every(p => frameOf(p.id)?.drawn)); i++) await frame();
		await settle(12);
		return inlineInk.images(rig.path).length;
	},
	async clip() {
		for (let i = 0; i < 120 && board.held === null; i++) await frame();
		return board.held instanceof File ? colours(board.held) : board.held;
	},
	async put(color, w, h) { board.held = new File([await pngBytes(color, w, h)], "image.png", { type: "image/png" }); },
	empty() { board.held = null; },
	hold() { board.gate = new Promise(done => { board.open = done; }); },
	letGo() { board.gate = null; board.open(); },
	state() { return { input: rig.overlay.container.getAttribute("data-handwriting-input") ?? "typing", keys: rig.view.hasFocus, picked: [...rig.overlay.selection.imageIds], texts: board.texts }; },
	steps() { return undoDepth(rig.view.state); },
	lock() { inlineInk.record(rig.path).duplicateLocked = true; },
	mouseInkOn(keyboard) { setMouseInk(true); if (keyboard) keyboardOrPen(); else refreshAllStrips(); },
	modes() { return { mouseInk: mouseInkEnabled(), keyboard: !penInkEnabled() }; },
	button(name) {
		const named = (b) => b.dataset.tipLabel ?? b.getAttribute("aria-label") ?? "";
		const b = [...rig.pane.querySelectorAll(".handwriting-mobile-tool")].find(b => named(b) === name || named(b).startsWith(name + ":"));
		if (!b) return null;
		const r = b.getBoundingClientRect(), p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		return b.contains(document.elementFromPoint(p.x, p.y)) ? p : null;
	},
	grips() {
		const o = rig.overlay, box = o.selectionBounds(), zoom = o.camera.snapshot.zoom;
		const at = (p) => ({ ...toScreen(p), is: o.selectionContactAt(p, "mouse") });
		return { corner: at(handlePoints(box, zoom, o.cssScale).se), attach: at(attachButtonPoint(box, zoom, o.cssScale)) };
	},
	rows(run) {
		const i = info(), rows = [];
		const menu = { addItem(add) { const row = { title: "", icon: "", fn: null }; rows.push(row); add({ setTitle(v) { row.title = v; return this; }, setIcon(v) { row.icon = v; return this; }, setSection() { return this; }, onClick(fn) { row.fn = fn; return this; } }); return this; } };
		for (const cb of events.get("editor-menu") ?? []) cb(menu, i.editor, i);
		rows.find(r => r.title === run)?.fn();
		return rows.map(r => [r.title, r.icon]);
	},
});
`;

type Pt = { x: number; y: number };
type Pic = { id: string; x: number; y: number; w: number; h: number; z: number; mid: Pt; drawn: boolean; dots: [number, number] | null };
type Clip = { dots: [number, number]; top: number[]; foot: number[] } | string | null;
type State = { input: string; keys: boolean; picked: string[]; texts: number };
type Placed = { id: string; x: number; y: number; w: number; h: number; dots: [number, number]; color?: string; behind?: boolean; turned?: boolean; fine?: boolean };
type Mount = { pictures: Placed[]; canvas?: boolean; path?: string; left?: number; width?: number; column?: number };

let browser: Browser, script: string;
const call = <T>(page: Page, method: string, ...args: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).B[m](...a), [method, args] as const) as Promise<T>;
const pictures = (page: Page) => call<Pic[]>(page, "pictures");
const clip = (page: Page) => call<Clip>(page, "clip");
const state = (page: Page) => call<State>(page, "state");
const doc = (page: Page) => call<string>(page, "doc");

beforeAll(async () => {
	const b = await build({ stdin: { contents: BEHIND_PAGE + PAGE_MORE, resolveDir: here("."), loader: "ts", sourcefile: "pictureCopyPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const TEXT = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the note, some plain words to stand beside.`).join("\n");
const RED: Placed = { id: "red", x: 390, y: 270, w: 120, h: 80, dots: [240, 160], color: "#c02020" };
const RED_DOT = [192, 32, 32, 255], COPY = "Copy image", SEND = "Send image behind text", BRING = "Bring image in front of text";

async function onNote(mounts: Mount[], run: (page: Page) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: script });
		for (const m of mounts) expect(await call(page, "mountCopy", { text: TEXT, ...m }), "premise: [zoom, Infinite canvas]").toEqual([1, !!m.canvas]);
		await run(page);
		expect(errors, "page errors").toEqual([]);
	} finally { await context.close(); }
}
async function paste(page: Page, want: number): Promise<Pic[]> {
	await page.keyboard.press("Control+v");
	expect(await call(page, "landed", want), "pictures on the note").toBe(want);
	return pictures(page);
}
const step = (a: Pic, b: Pic) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
async function rightClick(page: Page, p: Pt, run?: string): Promise<[string, string][]> {
	await page.mouse.click(p.x, p.y, { button: "right" });
	return call(page, "rows", run);
}

const MODES = [false, true].flatMap(canvas => [0.5, 1, 2].map(zoom => ({ name: `${canvas ? "Infinite canvas" : "an ordinary note"} at ${zoom * 100} %`, canvas, zoom })));

it.each(MODES)("$name: click on the picture, Ctrl+C, Ctrl+V twice with the mouse still on it: two more of its size, none on another, one Undo each", async (m) => {
	await onNote([{ canvas: m.canvas, pictures: [RED] }], async (page) => {
		expect(await call(page, "zoomTo", m.zoom), "premise: the zoom").toBeCloseTo(m.zoom, 5);
		const [red] = await pictures(page) as [Pic], text = await doc(page), at = { x: red.mid.x + 5, y: red.mid.y - 3 };
		expect([red.drawn, red.w, red.h, red.dots], "premise: the picture").toEqual([true, 120, 80, [240, 160]]);
		await page.mouse.click(at.x, at.y);
		await page.keyboard.press("Control+c");
		expect(await clip(page), "on the clipboard: its own dots, whatever the zoom").toEqual({ dots: [240, 160], top: RED_DOT, foot: RED_DOT });
		expect(await state(page)).toEqual({ input: "writing", keys: true, picked: ["red"], texts: 0 });
		const steps = await call<number>(page, "steps");
		await paste(page, 2);
		const all = await paste(page, 3), box = ({ mid: _mid, ...rest }: Pic) => rest;
		expect(box(all[0]!), "the first one stays as it was").toEqual(box(red));
		for (const pic of all.slice(1)) expect([pic.w, pic.h, pic.dots, pic.drawn], "as large on the page as the first").toEqual([120, 80, [240, 160], true]);
		const near = [step(all[0]!, all[1]!), step(all[0]!, all[2]!), step(all[1]!, all[2]!)];
		expect(near.every(d => d >= 15.5), `each a step from the others ${JSON.stringify(near)}`).toBe(true);
		expect([await doc(page) === text, await call<number>(page, "steps") - steps], "[the note's text as before, undo steps]").toEqual([true, 2]);
		for (const left of [2, 1]) {
			await call(page, "undo");
			expect((await pictures(page)).length, "one Undo takes back one paste").toBe(left);
		}
	});
}, 120_000);

it("Ctrl+V right behind Ctrl+C, the copy still on its way: the picture just copied comes, not what the clipboard had before", async () => {
	await onNote([{ pictures: [RED] }], async (page) => {
		await call(page, "put", "#20a020", 60, 40);
		await call(page, "hold");
		const [red] = await pictures(page) as [Pic];
		await page.mouse.click(red.mid.x, red.mid.y);
		await page.keyboard.press("Control+c");
		await page.keyboard.press("Control+v");
		await call(page, "settle", 30);
		await call(page, "letGo");
		expect(await call(page, "landed", 2), "pictures on the note").toBe(2);
		const [, second] = await pictures(page);
		expect([second!.w, second!.h, second!.dots]).toEqual([120, 80, [240, 160]]);
	});
}, 120_000);

it("a picture on one note, pasted on another where a picture was clicked last: as large there, and the first note keeps its one", async () => {
	const green: Placed = { id: "green", x: 60, y: 60, w: 60, h: 40, dots: [60, 40], color: "#20a020" };
	await onNote([{ width: 640, pictures: [{ ...RED, x: 100 }] }, { path: "other.md", left: 660, width: 520, pictures: [green] }], async (page) => {
		const [there] = await pictures(page) as [Pic];
		await call(page, "use", "behind.md");
		const [red] = await pictures(page) as [Pic];
		await page.mouse.click(red.mid.x, red.mid.y);
		await page.keyboard.press("Control+c");
		expect(await clip(page)).toMatchObject({ dots: [240, 160] });
		await page.mouse.click(there.mid.x, there.mid.y);
		await page.mouse.move(900, 400);
		await call(page, "use", "other.md");
		const [, second] = await paste(page, 2);
		expect([second!.w, second!.h, Math.abs(second!.mid.x - 900) <= 1, Math.abs(second!.mid.y - 400) <= 1], "[its size, under the pointer]").toEqual([120, 80, true, true]);
		await call(page, "use", "behind.md");
		expect((await pictures(page)).map(p => p.id)).toEqual(["red"]);
	});
}, 120_000);

it("another picture with the same dots as the one just copied: at its own size; and the copied one again: as large as the first", async () => {
	await onNote([{ pictures: [RED] }], async (page) => {
		const [red] = await pictures(page) as [Pic];
		await page.mouse.click(red.mid.x, red.mid.y);
		await page.keyboard.press("Control+c");
		expect(await clip(page)).toMatchObject({ dots: [240, 160], top: RED_DOT });
		await paste(page, 2);
		await call(page, "put", "#20a020", 240, 160);
		const [, again, other] = await paste(page, 3);
		expect([[again!.w, again!.h], [other!.w, other!.h]]).toEqual([[120, 80], [240, 160]]);
	});
}, 120_000);

it("a large picture of thin lines with a half clear part, shown at an eighth: the second one is as large as the first", async () => {
	await onNote([{ pictures: [{ id: "fine", x: 300, y: 200, w: 150, h: 100, dots: [1200, 800], fine: true }] }], async (page) => {
		const [fine] = await pictures(page) as [Pic];
		await page.mouse.click(fine.mid.x, fine.mid.y);
		await page.keyboard.press("Control+c");
		expect(await clip(page)).toMatchObject({ dots: [1200, 800] });
		const [, second] = await paste(page, 2);
		expect([second!.w, second!.h, second!.dots]).toEqual([150, 100, [1200, 800]]);
	});
}, 120_000);

it("a picture tied to words that moved down, the mouse on it: the second one stands a step beside the place where it is shown", async () => {
	type Shown = Pt & { mid: Pt };
	await onNote([{ pictures: [RED] }], async (page) => {
		const [red] = await pictures(page) as [Pic];
		await page.mouse.click(red.mid.x, red.mid.y);
		const { attach } = await call<Grips>(page, "grips");
		await page.mouse.click(attach.x, attach.y);
		await call(page, "settle", 20);
		expect(await call(page, "ties"), "premise: tied").toMatchObject([{ kind: "pin", image: "red" }]);
		const was = await call<Shown>(page, "shown", "red");
		await call(page, "type", 0, "One more line.\n".repeat(4));
		await call(page, "settle", 30);
		const first = await call<Shown>(page, "shown", "red");
		expect([first.x - was.x, first.y - was.y], "premise: it went down with its words").toEqual([expect.closeTo(0, 0), expect.closeTo(96, 0)]);
		await page.mouse.click(first.mid.x, first.mid.y);
		await page.keyboard.press("Control+c");
		expect(await clip(page)).toMatchObject({ dots: [240, 160] });
		const second = await call<Shown>(page, "shown", (await paste(page, 2))[1]!.id), now = await call<Shown>(page, "shown", "red");
		expect(Math.max(Math.abs(second.x - now.x), Math.abs(second.y - now.y)), JSON.stringify([now, second])).toBeGreaterThanOrEqual(15.5);
	});
}, 120_000);

it("a photo that the page turns: the clipboard and the second one have it turned the same way", async () => {
	await onNote([{ pictures: [{ id: "photo", x: 300, y: 200, w: 45, h: 90, dots: [60, 120], turned: true }] }], async (page) => {
		const [photo] = await pictures(page) as [Pic];
		expect(photo.dots, "premise: the browser turns it").toEqual([60, 120]);
		await page.mouse.click(photo.mid.x, photo.mid.y);
		await page.keyboard.press("Control+c");
		const held = await clip(page) as Exclude<Clip, string | null>;
		expect(held, "a picture on the clipboard").toMatchObject({ dots: [60, 120] });
		expect([held.top[0]! > 150, held.top[2]! < 80, held.foot[0]! < 80, held.foot[2]! > 150], `red on top, blue at the foot ${JSON.stringify(held)}`).toEqual([true, true, true, true]);
		const [, second] = await paste(page, 2);
		expect([second!.w, second!.h, second!.dots]).toEqual([45, 90, [60, 120]]);
	});
}, 120_000);

it.each([
	["in front of the text", false, "writing", SEND],
	["behind the text", true, "typing", BRING],
] as const)("right-click, Copy image, on a picture %s that nobody picked: in full colour on the clipboard, and Ctrl+V puts it on the page, in front, at its size", async (_name, behind, input, depth) => {
	await onNote([{ pictures: [{ ...RED, behind }] }], async (page) => {
		const [red] = await pictures(page) as [Pic], text = await doc(page), rows = await rightClick(page, red.mid);
		expect(red.z < 0, "premise: its side of the text").toBe(behind);
		expect(rows.filter(([title]) => title === COPY || title === depth)).toEqual([[depth, behind ? "bring-to-front" : "send-to-back"], [COPY, "copy"]]);
		expect((await state(page)).input, "the right-click alone").toBe(input);
		await rightClick(page, red.mid, COPY);
		expect(await clip(page)).toEqual({ dots: [240, 160], top: RED_DOT, foot: RED_DOT });
		expect(await state(page)).toEqual({ input: "writing", keys: true, picked: [], texts: 0 });
		const [first, second] = await paste(page, 2) as [Pic, Pic];
		expect([first.x, first.y, first.z, second.w, second.h, second.z >= 0, second.drawn, await doc(page) === text]).toEqual([red.x, red.y, red.z, 120, 80, true, true, true]);
		expect(step(first, second), "a step beside the first").toBeGreaterThanOrEqual(15.5);
	});
}, 120_000);

it("a picture in the blank page beside the text, the keys in another field: Copy image gives the note the keys, and Ctrl+V works", async () => {
	await onNote([{ column: 400, pictures: [{ ...RED, x: 560 }] }], async (page) => {
		const [red] = await pictures(page) as [Pic];
		expect(await page.evaluate(([x, y]) => {
			document.body.appendChild(document.createElement("input")).focus();
			return !!document.elementFromPoint(x, y)?.closest(".cm-content");
		}, [red.mid.x, red.mid.y] as const), "premise: no text there").toBe(false);
		await rightClick(page, red.mid, COPY);
		expect(await clip(page)).toMatchObject({ dots: [240, 160] });
		expect(await state(page)).toEqual({ input: "writing", keys: true, picked: [], texts: 0 });
		const [, second] = await paste(page, 2);
		expect([second!.w, second!.h]).toEqual([120, 80]);
	});
}, 120_000);

it("the menu beside a picture has no Copy image, and a right-click there leaves the note typing", async () => {
	await onNote([{ pictures: [RED] }], async (page) => {
		const [red] = await pictures(page) as [Pic];
		expect((await rightClick(page, { x: red.mid.x - 80, y: red.mid.y })).map(([title]) => title)).not.toContain(COPY);
		expect((await state(page)).input).toBe("typing");
		expect((await rightClick(page, red.mid)).map(([title]) => title), "CONTROL: on it").toContain(COPY);
	});
}, 120_000);

it("two pictures over each other: Copy image takes the one on top, also when the other one is picked", async () => {
	const blue: Placed = { ...RED, id: "blue", x: RED.x + 60, y: RED.y + 30, color: "#2020c0" };
	await onNote([{ pictures: [RED, blue] }], async (page) => {
		const [red, top] = await pictures(page) as [Pic, Pic], both = { x: (red.mid.x + top.mid.x) / 2, y: (red.mid.y + top.mid.y) / 2 };
		await page.mouse.click(red.mid.x - 40, red.mid.y - 25);
		expect((await state(page)).picked, "premise: the lower one is picked").toEqual(["red"]);
		await rightClick(page, both, COPY);
		expect(await clip(page)).toMatchObject({ top: [32, 32, 192, 255] });
		await call(page, "empty");
		await rightClick(page, { x: red.mid.x - 40, y: red.mid.y - 25 }, COPY);
		expect(await clip(page), "where the lower one stands alone").toMatchObject({ top: RED_DOT });
	});
}, 120_000);

it("a locked note: Copy image is there and copies, the row that changes the note is not, and a paste brings nothing", async () => {
	await onNote([{ pictures: [RED] }], async (page) => {
		const [red] = await pictures(page) as [Pic];
		await call(page, "lock");
		expect((await rightClick(page, red.mid, COPY)).filter(([title]) => title === COPY || title === SEND)).toEqual([[COPY, "copy"]]);
		expect(await clip(page)).toMatchObject({ dots: [240, 160] });
		await page.keyboard.press("Control+v");
		await call(page, "settle", 60);
		expect((await pictures(page)).map(p => p.id)).toEqual(["red"]);
	});
}, 120_000);

async function mouseInk(page: Page, by: string, keyboard: boolean): Promise<void> {
	if (by === "its command") await call(page, "mouseInkOn", keyboard);
	else for (const name of keyboard ? ["Pen", "Keyboard mode (pen input off)"] : ["Pen"]) {
		const at = await call<Pt | null>(page, "button", name);
		expect(at, `premise: ${name} stands in the toolbar`).not.toBeNull();
		await page.mouse.click(at!.x, at!.y);
		await call(page, "settle", 12);
	}
	expect(await call(page, "modes"), "premise").toEqual({ mouseInk: true, keyboard });
}
async function pull(page: Page, from: Pt, x: number, y: number): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(from.x + x, from.y + y, { steps: 6 });
	await page.mouse.up();
	await call(page, "settle", 20);
}
const drawn = async (page: Page) => (await call<unknown[]>(page, "strokes")).length;
type Grips = { corner: Pt & { is: string }; attach: Pt & { is: string } };
const WAYS = [false, true].flatMap(canvas => ["its command", "a click on Pen"].map(by => ({ name: canvas ? "Infinite canvas" : "an ordinary note", canvas, by })));

it.each(WAYS)("Keyboard mode, Mouse ink on by $by, $name: the mouse picks the picture, moves it, sizes it by a corner and ties it with Attach, then Ctrl+C and Ctrl+V", async ({ canvas, by }) => {
	await onNote([{ canvas, pictures: [RED] }], async (page) => {
		await mouseInk(page, by, true);
		const [red] = await pictures(page) as [Pic], text = await doc(page);
		await page.mouse.click(red.mid.x, red.mid.y);
		expect((await state(page)).picked, "a click").toEqual(["red"]);
		await pull(page, red.mid, 60, 30);
		const [moved] = await pictures(page) as [Pic];
		expect([moved.mid.x - red.mid.x, moved.mid.y - red.mid.y, moved.w, moved.h].map(Math.round), "a pull").toEqual([60, 30, 120, 80]);
		const { corner } = await call<Grips>(page, "grips");
		expect(corner.is, "premise: a corner").toBe("handle");
		await pull(page, corner, 45, 30);
		const [sized] = await pictures(page) as [Pic];
		expect([sized.w > 140, sized.w / sized.h], "a pull on the corner").toEqual([true, expect.closeTo(1.5, 1)]);
		const { attach } = await call<Grips>(page, "grips");
		expect([attach.is, (await call<unknown[]>(page, "ties")).length], "premise: its Attach button, and no tie yet").toEqual(["button", 0]);
		await page.mouse.click(attach.x, attach.y);
		await call(page, "settle", 20);
		expect(await call(page, "ties"), "a click on Attach").toMatchObject([{ kind: "pin", image: "red" }]);
		const [tied] = await pictures(page) as [Pic];
		await page.mouse.click(tied.mid.x, tied.mid.y);
		await page.keyboard.press("Control+c");
		expect(await clip(page)).toMatchObject({ dots: [240, 160] });
		const [, second] = await paste(page, 2) as [Pic, Pic];
		expect([second.w, second.h]).toEqual([expect.closeTo(sized.w, 1), expect.closeTo(sized.h, 1)]);
		expect([await drawn(page), await doc(page) === text], "[strokes, the text stands]").toEqual([0, true]);
	});
}, 120_000);

it.each(["its command", "a click on Pen"])("Keyboard mode, Mouse ink on by %s: a click beside the picture lets go of it and puts the cursor there, and a letter goes in there", async (by) => {
	await onNote([{ pictures: [RED] }], async (page) => {
		await mouseInk(page, by, true);
		const [red] = await pictures(page) as [Pic], pos = TEXT.indexOf("Line 9 of") + 4, at = await call<{ left: number; top: number; bottom: number }>(page, "coords", pos);
		await page.mouse.click(red.mid.x, red.mid.y);
		expect(await state(page), "premise: picked").toMatchObject({ picked: ["red"], input: "writing" });
		await page.mouse.click(at.left + 1, (at.top + at.bottom) / 2);
		expect([await state(page), await call(page, "caret")]).toEqual([{ input: "typing", keys: true, picked: [], texts: 0 }, pos]);
		await page.keyboard.type("x");
		await call(page, "settle", 6);
		expect([await doc(page), await drawn(page)]).toEqual([TEXT.slice(0, pos) + "x" + TEXT.slice(pos), 0]);
	});
}, 120_000);

it.each(["its command", "a click on Pen"])("CONTROL: a tool lit, Mouse ink on by %s: the mouse draws over the picture and does not pick it", async (by) => {
	await onNote([{ pictures: [RED] }], async (page) => {
		await mouseInk(page, by, false);
		const [red] = await pictures(page) as [Pic];
		await pull(page, red.mid, 40, 15);
		const [after] = await pictures(page) as [Pic];
		expect([await drawn(page), (await state(page)).picked, after.x, after.y, after.w, after.h]).toEqual([1, [], red.x, red.y, 120, 80]);
	});
}, 120_000);
