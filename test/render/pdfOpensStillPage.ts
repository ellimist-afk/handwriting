import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { PdfInkController } from "../../src/pdf/PdfInkController";
import { installHostDom } from "./penMarks";

installHostDom();

type Zoom = "page-width" | "page-fit" | "page-height" | number;
export interface Opening {
	ours: boolean;
	pane: number;
	height?: number;
	pages: readonly (readonly [number, number])[];
	zoom?: Zoom;
	at?: readonly [number, number, number];
	panel?: boolean;
	after?: boolean;
	early?: number;
	resize?: readonly (readonly [number, number])[];
	click?: "old" | "early" | "rest" | "panel";
}

const POINT = 4 / 3, FRAME = 1000 / 60, SLIDE = 275;
const INK = { x: 200, y: 120 };
const ink = [[100, 120, 4, 0], [200, 150, 0, 3]].map(([x, y, dx, dy], n): InkStroke => {
	const points = Array.from({ length: 41 }, (_, i) => ({ x: x! + dx! * i, y: y! + dy! * i, pressure: 0.6, t: 8 * i }));
	return { id: `ink-${n}`, page: 1, tool: "pen", color: "#d02020", width: 3, points, bbox: computeBBox(points, 3), createdAt: 1 };
});

let controller: PdfInkController | undefined;
let leaf: HTMLElement, list: HTMLElement, content: HTMLElement, box: HTMLElement, viewer: HTMLElement;
let sizes: Opening["pages"] = [], scale = 1, kept: Zoom = 1;
let place: { page: number; left: number; top: number } | null = null;
let slide: Animation | undefined, slid = 0;

const pagesIn = () => Array.from(viewer.children).filter((el): el is HTMLElement => el.matches(".page"));

function fit(zoom: Zoom) {
	if (typeof zoom === "number") return zoom;
	const [w, h] = sizes[(place?.page ?? 1) - 1]!;
	const across = (box.clientWidth - 40) / (w * POINT), down = (box.clientHeight - 16) / (h * POINT);
	return zoom === "page-width" ? across : zoom === "page-height" ? down : Math.min(across, down);
}

function draw() {
	viewer.style.setProperty("--scale-factor", String(scale * POINT));
	pagesIn().forEach((page, i) => {
		const [w, h] = sizes[i]!;
		page.style.width = `round(down, var(--scale-factor) * ${w}px, 1px)`;
		page.style.height = `round(down, var(--scale-factor) * ${h}px, 1px)`;
	});
}

function scrollToPage(page: HTMLElement, left: number, top: number) {
	let parent = page.offsetParent as HTMLElement;
	let x = page.offsetLeft + left, y = page.offsetTop + top;
	while (parent.clientHeight === parent.scrollHeight && parent.clientWidth === parent.scrollWidth) {
		x += parent.offsetLeft;
		y += parent.offsetTop;
		parent = parent.offsetParent as HTMLElement;
	}
	parent.scrollLeft = x;
	parent.scrollTop = y;
}

function locate() {
	const all = pagesIn(), i = Math.max(0, all.findIndex(p => p.offsetTop + p.offsetHeight > box.scrollTop));
	const page = all[i], unit = scale * POINT;
	if (page) place = { page: i + 1, left: Math.round((box.scrollLeft - page.offsetLeft) / unit), top: Math.round((box.scrollTop - page.offsetTop) / unit) };
}

function setScale(zoom: Zoom) {
	kept = zoom;
	const next = fit(zoom);
	if (Math.abs(next - scale) < 1e-15) return;
	scale = next;
	draw();
	if (place) scrollToPage(pagesIn()[place.page - 1]!, place.left * scale * POINT, place.top * scale * POINT);
	locate();
}

function refit() {
	if (kept === "page-width" || kept === "page-fit") setScale(kept);
}

function wanted(o: Opening) {
	const [page, left, top] = o.at ?? [1, 0, 0];
	setScale(o.zoom ?? "page-width");
	scrollToPage(pagesIn()[page - 1]!, left * scale * POINT, top * scale * POINT);
	locate();
}

function pagesGoIn(o: Opening) {
	sizes = o.pages.map(() => o.pages[0]!);
	scale = 1;
	place = null;
	viewer.replaceChildren();
	o.pages.forEach((_, i) => { viewer.createDiv({ cls: "page" }).dataset.pageNumber = String(i + 1); });
	draw();
}

function pageDrawn(n: number) {
	const page = pagesIn()[n]!, canvas = page.createDiv({ cls: "canvasWrapper" }).createEl("canvas");
	canvas.width = canvas.height = 8;
}

function press(el: Element) {
	const at = { bubbles: true, cancelable: true, composed: true };
	el.dispatchEvent(new PointerEvent("pointerdown", { ...at, buttons: 1 }));
	el.dispatchEvent(new PointerEvent("pointerup", at));
	el.dispatchEvent(new MouseEvent("click", at));
}

const panelOpen = () => content.classList.contains("sidebarOpen");
function openPanel() {
	content.classList.add("sidebarMoving", "sidebarOpen");
	slide = box.getAnimations()[0];
	if (!slide) throw new Error("the panel's slide did not start");
	slide.pause();
	slid = 0;
}

function view(o: Opening) {
	controller?.unmount();
	controller = undefined;
	slide = undefined;
	document.body.replaceChildren();
	document.body.className = "theme-light mod-windows styled-scrollbars";
	list = document.body.createDiv({ cls: "nav-file-title" });
	list.style.cssText = "position:absolute;left:0;top:0;width:30px;height:30px";
	leaf = document.body.createDiv({ cls: "workspace-leaf-content" });
	leaf.style.cssText = `position:absolute;left:40px;top:30px;width:${o.pane}px;height:${o.height ?? 640}px`;
	const pane = leaf.createDiv({ cls: "view-content" });
	pane.style.cssText = "width:100%;height:100%;display:flex;flex-direction:column";
	const bar = pane.createDiv({ cls: "pdf-toolbar" });
	for (const cls of ["fit", "zoom", "panel"]) bar.createDiv({ cls }).textContent = cls;
	const container = pane.createDiv({ cls: "pdf-container" });
	content = container.createDiv({ cls: "pdf-content-container" });
	box = content.createDiv({ cls: "pdf-viewer-container" });
	box.addEventListener("transitionend", () => { refit(); refit(); });
	box.addEventListener("scroll", () => requestAnimationFrame(locate));
	box.addEventListener("wheel", e => {
		if (!e.ctrlKey) return;
		e.preventDefault();
		setScale(Math.round(scale * Math.exp(-e.deltaY / 100) * 100) / 100);
	});
	viewer =box.createDiv({ cls: "pdfViewer" });
	content.createDiv({ cls: "pdf-sidebar-container" });
	if (!o.ours) return;
	controller = new PdfInkController(leaf, window, n => ink.filter(s => s.page === n), () => "stored.pdf", () => ink, () => {});
	controller.mount();
}

function inkAt(page: HTMLElement) {
	const r = page.getBoundingClientRect(), edge = parseFloat(getComputedStyle(page).borderLeftWidth), unit = scale * POINT;
	let across = 0, x = 0, down = 0, y = 0;
	for (const canvas of page.querySelectorAll<HTMLCanvasElement>("canvas.handwriting-pdf-ink")) {
		if (!canvas.width || !canvas.height) continue;
		const c = canvas.getBoundingClientRect(), data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
		for (let i = 3; i < data.length; i += 4) {
			if (data[i]! <= 32) continue;
			const px = c.left + ((i >> 2) % canvas.width + 0.5) * c.width / canvas.width - r.left - edge;
			const py = c.top + (Math.floor((i >> 2) / canvas.width) + 0.5) * c.height / canvas.height - r.top - edge;
			if (py > 180 * unit && py < 240 * unit) { across++; x += px; }
			if (px > 130 * unit && px < 180 * unit) { down++; y += py; }
		}
	}
	return across && down ? [x / across - INK.x * unit, y / down - INK.y * unit] as const : null;
}

export type Row = ReturnType<typeof read>;
function read() {
	const page = pagesIn()[0], pane = leaf.getBoundingClientRect(), port = box.getBoundingClientRect();
	const r = page?.getBoundingClientRect();
	return {
		page: r ? [r.left - pane.left, r.top - port.top, r.width] as const : null,
		drawn: !!page?.querySelector(".canvasWrapper canvas"),
		scale, pad: viewer.style.padding, bars: [port.width - box.clientWidth, port.height - box.clientHeight],
		moved: getComputedStyle(viewer).translate, runs: viewer.getAnimations().length,
		others: box.getAnimations().filter(a => a !== slide).length,
		ink: page ? inkAt(page) : null,
	};
}

const painted = new MessageChannel();
function frame(act?: () => void | Promise<void>) {
	return new Promise<Row>((resolve, reject) => requestAnimationFrame(async () => {
		try {
			await act?.();
			if (slide) {
				slid += FRAME;
				if (slid < SLIDE) slide.currentTime = slid;
				else {
					slide.finish();
					slide = undefined;
				}
			}
		} catch (e) { reject(e); }
		painted.port1.onmessage = () => resolve(read());
		painted.port2.postMessage(0);
	}));
}

async function rest(n = 40) {
	for (let i = 0; i < n; i++) await frame();
}

async function open(o: Opening): Promise<Row[]> {
	if (o.after) await open({ ...o, ours: o.ours, after: false, click: undefined, resize: undefined, at: undefined, zoom: "page-width", pages: [[612, 792], [612, 792]] });
	else view(o);
	const steps = new Map<number, (() => void)[]>();
	const at = (n: number, ...acts: (() => void)[]) => { steps.set(n, [...steps.get(n) ?? [], ...acts]); };
	const pages = o.click === "old" ? 0 : 3, sized = pages + (o.early ?? 0), drawn = sized + 1;
	at(0, () => press(o.click === "old" ? pagesIn()[0]! : list));
	at(pages, () => pagesGoIn(o));
	if (o.click === "early") at(sized, () => press(pagesIn()[0]!));
	at(sized, () => wanted(o));
	at(drawn, () => pageDrawn(0));
	if (o.panel && !panelOpen()) at(drawn, openPanel);
	at(drawn + 1, ...o.pages.slice(1).map((_, i) => () => pageDrawn(i + 1)));
	if (new Set(o.pages.map(String)).size > 1) at(drawn + 1, () => { sizes = o.pages; draw(); wanted(o); });
	if (!o.after) at(12, refit);
	const still = 50;
	if (o.click === "rest") at(still - 10, () => press(pagesIn()[0]!));
	if (o.click === "panel") at(still, () => press(leaf.querySelector(".pdf-toolbar .panel")!), openPanel);
	for (const [n, width] of o.resize ?? []) at(still + n, () => { leaf.style.width = `${width}px`; });
	if (o.resize) at(still + o.resize.at(-1)![0] + 12, refit);
	const rows: Row[] = [];
	for (let i = 0; i < 90; i++) rows.push(await frame(async () => {
		for (const act of steps.get(i) ?? []) { act(); await new Promise<void>(r => queueMicrotask(r)); }
	}));
	return rows;
}

export type Cause = "bar" | "key" | "pinch" | "finger" | "command" | "late" | "list" | "pane";
async function fitBy(cause: Cause): Promise<{ before: Row; rows: Row[] }> {
	await open({ ours: true, pane: 700, pages: [[612, 792], [612, 792]], zoom: cause === "pane" ? 0.9 : 1.25 });
	box.scrollTo(0, 0);
	await rest(6);
	const before = read();
	if (cause === "late") {
		press(pagesIn()[0]!);
		await rest(6);
	}
	const bar = leaf.querySelector<HTMLElement>(cause === "pane" ? ".pdf-toolbar .panel" : ".pdf-toolbar .fit")!;
	const act = () => {
		if (cause === "pane") leaf.style.width = "900px";
		else setScale("page-width");
	};
	const rows = [await frame(() => {
		if (cause === "bar" || cause === "pane") {
			bar.addEventListener("click", act, { once: true });
			press(bar);
		} else if (cause === "key") {
			box.tabIndex = -1;
			box.focus();
			window.addEventListener("keydown", act, { once: true });
			box.dispatchEvent(new KeyboardEvent("keydown", { key: "-", ctrlKey: true, bubbles: true }));
		} else {
			if (cause === "list") press(list);
			const fingers = cause === "pinch" ? 2 : cause === "finger" ? 1 : 0;
			const touches = Array.from({ length: fingers }, (_, identifier) => new Touch({ identifier, target: box, clientX: 200 + 90 * identifier, clientY: 200 }));
			if (fingers) box.dispatchEvent(new TouchEvent("touchmove", { touches, bubbles: true }));
			act();
		}
	})];
	while (rows.length < 45 || rows.at(-1)!.runs) rows.push(await frame());
	return { before, rows };
}

async function fresh() {
	const o: Opening = { ours: true, pane: 700, pages: [[612, 792], [612, 792]], zoom: 1.25 };
	view(o);
	await frame(() => { pagesGoIn(o); wanted(o); pageDrawn(0); });
	await rest(2);
}

async function leave() {
	await fresh();
	controller!.unmount();
	const pads = [viewer.style.padding];
	await rest(30);
	return [...pads, viewer.style.padding];
}

const SPOT = { x: 340, y: 300 };

async function fingers(grow: number, over: number) {
	await fresh();
	const page = pagesIn()[0]!, was = page.getBoundingClientRect();
	const fx = (SPOT.x - was.left) / was.width, fy = (SPOT.y - was.top) / was.height;
	let start = 0;
	const send = (type: string) => {
		const now = performance.now();
		if (type === "touchstart") start = now;
		const apart = 50 * (1 + (grow - 1) * Math.min(1, (now - start) / over));
		const both = [-apart, apart].map((x, identifier) => new Touch({ identifier, target: page, clientX: SPOT.x + x, clientY: SPOT.y, radiusX: 4, radiusY: 4, force: 0.5 }));
		page.dispatchEvent(new TouchEvent(type, { touches: type === "touchend" ? [] : both, changedTouches: both, bubbles: true, cancelable: true }));
	};
	const step = async (act?: () => void) => {
		const { pad, runs, scale } = await frame(act), r = page.getBoundingClientRect();
		return { pad, runs, scale, wide: r.width / was.width, off: [r.left + fx * r.width - SPOT.x, r.top + fy * r.height - SPOT.y] as const };
	};
	const before = viewer.style.padding, down = [await step(() => send("touchstart"))];
	while (performance.now() - start < 700) down.push(await step(() => send("touchmove")));
	const up = [await step(() => send("touchend"))];
	while (up.length < 45) up.push(await step());
	return { before, down, up };
}

async function hover() {
	await fresh();
	const ring = () => {
		const r = box.querySelector(".handwriting-pdf-cursor")?.getBoundingClientRect();
		return r?.width ? [r.left + r.width / 2 - SPOT.x, r.top + r.height / 2 - SPOT.y] as const : null;
	};
	const still = { pointerType: "pen", pointerId: 7, isPrimary: true, clientX: SPOT.x, clientY: SPOT.y, bubbles: true, cancelable: true };
	await frame(() => { pagesIn()[0]!.dispatchEvent(new PointerEvent("pointermove", still)); });
	const before = { pad: viewer.style.padding, ring: ring() }, after: (typeof before)[] = [];
	for (let i = 0; i < 60 && !viewer.style.padding; i++) await frame();
	for (let i = 0; i < 5; i++) {
		after.push({ pad: viewer.style.padding, ring: ring() });
		await frame();
	}
	return { before, after };
}

const api = { open, fitBy, leave, fingers, hover };
declare global {
	interface Window { opening: typeof api }
}
window.opening = api;
