import { computeBBox, type InkStroke } from "../../src/ink/Stroke";
import { PdfInkController } from "../../src/pdf/PdfInkController";
import { PinchBridge } from "../../src/pdf/PinchBridge";
import { panScrollLimit } from "../../src/pdf/PanScroll";
import { frames, installHostDom } from "./penMarks";

installHostDom();
Object.defineProperty(Document.prototype, "win", {
	configurable: true, get(this: Document) { return this.defaultView; },
});

const saved = JSON.stringify([1, 3].map(page => {
	const points = Array.from({ length: 61 }, (_, i) => ({
		x: 300 + 4 * i, y: (page === 1 ? 158 : 718) + 5 * Math.sin(i / 8), pressure: 0.6, t: 8 * i,
	}));
	return { id: `ink-${page}`, page, tool: "pen", color: "#528ae0", width: 3,
		points, bbox: computeBBox(points, 3), createdAt: 32, extra: { keep: true } };
}));

let controller: PdfInkController | undefined;
let plainBridge: PinchBridge | undefined;
let scroller: HTMLElement, viewer: HTMLElement;
let pages: HTMLElement[], ink: InkStroke[], scale: number, writes: number;
let moves = 0, prevented = 0, cancelled = 0;
let added: InkStroke[] = [];
let wide = 0;
let styleWrites = 0;
const viewerStyle = new MutationObserver(records => { styleWrites += records.length; });

function size(ratio: number) {
	scale = ratio;
	pages.forEach((page, i) => {
		page.style.width = `${(i === wide ? +page.dataset.wide! : 800) * scale}px`;
		page.style.height = `${Math.round((i === wide && wide !== 0 ? 800 : 1050) * scale)}px`;
		page.style.setProperty("--scale-factor", String(1.25 * scale));
	});
}

function button(ratio: number) {
	scroller.closest(".pdf-container")!.parentElement!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	size(ratio);
}

function wheel(e: WheelEvent) {
	if (!e.ctrlKey) return;
	e.preventDefault();
	const r = scroller.getBoundingClientRect();
	const next = Math.round(1.25 * scale * Math.exp(-e.deltaY / 100) * 100) / 125;
	const k = next / scale;
	const x = scroller.scrollLeft * k + (e.clientX - r.left) * (k - 1);
	const y = scroller.scrollTop * k + (e.clientY - r.top) * (k - 1);
	size(next);
	scroller.scrollTo(x, y);
}

function sheet(el: HTMLElement, n: number, dark: boolean) {
	const canvas = el.createDiv({ cls: "canvasWrapper" }).createEl("canvas");
	canvas.width = 800;
	canvas.height = 1050;
	canvas.style.cssText = "display:block;width:100%;height:100%";
	const c = canvas.getContext("2d")!;
	c.fillStyle = dark ? "#262626" : "#fff";
	c.fillRect(0, 0, 800, 1050);
	c.fillStyle = dark ? "#bcbcbc" : "#545454";
	c.font = "18px Arial";
	c.fillText(`0${n}`, 710, 986);
	for (let i = 0; i < 19; ++i) {
		c.fillStyle = dark ? "#3b3b3b" : "#e6e6e6";
		c.fillRect(80, 134 + 44 * i, 640, 1);
	}
	c.fillStyle = dark ? "#d9d9d9" : "#383838";
	c.font = "italic 32px Georgia";
	c.fillText(["I", "II", "III"][n - 1]!, 80, 100);
}

export type Host = (root: HTMLElement, strokes: InkStroke[]) => PdfInkController;

async function open(opts: { mixed?: boolean; dark?: boolean; plain?: boolean; count?: number; pane?: number } = {}, pane = window) {
	controller?.unmount();
	controller = undefined;
	plainBridge?.dispose();
	plainBridge = undefined;
	viewerStyle.disconnect();
	document.body.replaceChildren();
	document.body.className = opts.dark ? "theme-dark" : "theme-light";
	const root = document.body.createDiv({ cls: "pdf-container mod-themed" });
	scroller = root.createDiv({ cls: "pdf-viewer-container" });
	scroller.style.cssText = `position:relative;overflow:auto;width:${opts.pane ?? 816}px;height:600px;background:${opts.dark ? "#191919" : "#e3e3e3"}`;
	viewer = scroller.createDiv({ cls: "pdfViewer" });
	viewer.style.cssText = "padding:8px 0";
	styleWrites = 0;
	viewerStyle.observe(viewer, { attributes: true, attributeFilter: ["style"] });
	wide = opts.mixed ? 1 : 0;
	pages = Array.from({ length: opts.count ?? 3 }, (_, i) => {
		const el = viewer.createDiv({ cls: "page" });
		el.dataset.pageNumber = String(i + 1);
		el.dataset.wide = opts.mixed ? "1050" : "800";
		el.style.cssText = `position:relative;margin:${i ? 14 : 0}px auto 0;overflow:hidden`;
		if (!opts.count) sheet(el, i + 1, !!opts.dark);
		if (i === 2) {
			const span = el.createEl("span");
			span.textContent = "target three";
			span.style.cssText = "position:absolute;top:35%;left:62%;font:18px Georgia;color:" + (opts.dark ? "white" : "black");
		}
		return el;
	});
	if (pane !== window) pane.document.body.appendChild(root);
	size(1);
	moves = prevented = cancelled = writes = 0;
	added = [];
	scroller.addEventListener("wheel", wheel, { passive: false });
	root.addEventListener("touchmove", e => { moves++; if (e.defaultPrevented) prevented++; }, { passive: true });
	scroller.addEventListener("pointercancel", () => cancelled++);
	ink = JSON.parse(saved);
	if (opts.plain) {
		plainBridge = new PinchBridge(() => true, () => 1.25 * scale);
		plainBridge.attach(scroller);
	} else {
		if (window.mountGapBuild) controller = window.mountGapBuild(root, ink);
		else {
			controller = new PdfInkController(root, pane, n => ink.filter(s => s.page === n),
				() => "stored.pdf", () => ink, op => {
					writes++;
					if (op.type === "add") {
						ink.push(...op.strokes);
						added.push(...op.strokes);
					}
				});
			controller.mount();
		}
	}
	await frames(10);
}

function read() {
	const r = scroller.getBoundingClientRect(), x = r.left + scroller.clientLeft, y = r.top + scroller.clientTop;
	const w = scroller.clientWidth, h = scroller.clientHeight;
	const a = pages[0]!.getBoundingClientRect(), b = pages.at(-1)!.getBoundingClientRect();
	const m = pages[wide]!.getBoundingClientRect();
	return {
		left: m.left - x, right: x + w - m.right, top: a.top - y, bottom: y + h - b.bottom,
		x: scroller.scrollLeft, y: scroller.scrollTop, w, h, sw: scroller.scrollWidth, sh: scroller.scrollHeight,
		style: viewer.style.cssText, scale, moves, prevented, cancelled, viewport: visualViewport?.scale,
	};
}

function snapshot() {
	const { width, height } = pages[0]!.getBoundingClientRect();
	const boxes = pages.map(page => {
		const { left, top, right, bottom } = page.getBoundingClientRect();
		return { left, top, right, bottom };
	});
	return { ...read(), boxes, lefts: lefts(), pageWidth: width, pageHeight: height };
}

function nextLayout() {
	return new Promise<ReturnType<typeof snapshot>>(resolve => {
		const observer = new ResizeObserver(() => {
			observer.disconnect();
			resolve(snapshot());
		});
		observer.observe(pages[0]!);
	});
}

let resting: Promise<ReturnType<typeof snapshot>[]>;
function watchRest() {
	const start = scale;
	const marker = document.body.createDiv();
	marker.style.cssText = "position:absolute;top:0;left:0;height:1px;visibility:hidden";
	resting = new Promise(resolve => {
		const samples: ReturnType<typeof snapshot>[] = [];
		let quiet = 0;
		const observer = new ResizeObserver(() => {
			if (scale !== start) {
				samples.push(snapshot());
				quiet = viewer.style.transform || viewer.getAnimations().length ? 0 : quiet + 1;
				if (quiet === 3) {
					observer.disconnect();
					marker.remove();
					resolve(samples);
					return;
				}
			}
			requestAnimationFrame(() => { marker.style.width = marker.offsetWidth === 1 ? "2px" : "1px"; });
		});
		observer.observe(marker);
	});
}

let lifted: ReturnType<typeof nextLayout>;
function watchLift() {
	window.addEventListener("touchend", () => { lifted = nextLayout(); }, { once: true, capture: true });
	return snapshot();
}

async function firstFrame(ratio: number, step: "left" | "right" | "resize" | "scaleScroll" | { x: number; y: number }) {
	const after = nextLayout();
	if (typeof step === "string") {
		const scaled = scroller.scrollLeft * ratio / scale;
		button(ratio);
		if (step === "scaleScroll") scroller.scrollLeft = scaled;
		else if (step !== "resize") scroller.scrollLeft = step === "right" ? scroller.scrollWidth : 0;
	} else {
		scroller.dispatchEvent(new WheelEvent("wheel", {
			clientX: step.x, clientY: step.y, ctrlKey: true, deltaY: -100 * Math.log(ratio / scale),
			bubbles: true, cancelable: true,
		}));
	}
	return { immediate: snapshot(), first: await after };
}

async function zoom(ratio: number) {
	button(ratio);
	await frames(12);
}

async function at(x: number, y: number) {
	scroller.scrollTo(x, y);
	await frames(4);
	return read();
}

async function limits() {
	const start = await at(0, 0), end = await at(1e7, 1e7);
	return { sides: [start.left, end.right, start.top, end.bottom], start, end };
}

function spot() {
	const r = pages[0]!.getBoundingClientRect();
	return { x: r.left + r.width * 0.35, y: r.top + r.height * 0.32, scale };
}

async function navigate() {
	const target = pages[2]!.querySelector("span")!;
	const range = document.createRange();
	range.selectNodeContents(target);
	const selection = window.getSelection()!;
	selection.removeAllRanges();
	selection.addRange(range);
	target.scrollIntoView({ block: "center", inline: "center" });
	await frames(3);
	const result = range.getBoundingClientRect();
	const selected = selection.toString();
	pages[1]!.scrollIntoView({ block: "start", inline: "start" });
	await frames(3);
	const jump = pages[1]!.getBoundingClientRect();
	scroller.scrollTop = pages[2]!.offsetTop;
	await frames(3);
	return { selected, find: [result.x, result.y], center: result.x + result.width / 2,
		visible: result.left >= 0 && result.right <= scroller.clientWidth && result.top >= 0 && result.bottom <= scroller.clientHeight,
		jump: [jump.x, jump.y], outline: pages[2]!.getBoundingClientRect().top };
}

async function painted(n: number) {
	const page = pages[n - 1]!;
	await at(page.offsetLeft + 400, page.offsetTop + (n === 1 ? 0 : page.offsetHeight - 600));
	await frames(12);
	const pr = page.getBoundingClientRect();
	const canvas = Array.from(page.querySelectorAll<HTMLCanvasElement>("canvas.handwriting-pdf-ink")).find(c => {
		const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
		for (let i = 3; i < data.length; i += 4) if (data[i]! > 32) return true;
		return false;
	});
	if (!canvas) throw new Error(`No ink on page ${n}`);
	const cr = canvas.getBoundingClientRect();
	const rgba = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
	let count = 0, x = 0, y = 0;
	for (let i = 0; i < rgba.length; i += 4) {
		if (rgba[i + 3]! <= 32) continue;
		count++;
		x += (i / 4) % canvas.width + 0.5;
		y += Math.floor(i / 4 / canvas.width) + 0.5;
	}
	const center = [
		(cr.left - pr.left + x / count * cr.width / canvas.width) / (1.25 * scale),
		(cr.top - pr.top + y / count * cr.height / canvas.height) / (1.25 * scale),
	];
	const full = document.createElement("canvas");
	full.width = pr.width;
	full.height = pr.height;
	full.getContext("2d")!.drawImage(canvas, cr.x - pr.x, cr.y - pr.y, cr.width, cr.height);
	return { center, box: [pr.width, pr.height], pixels: full.toDataURL(),
		same: JSON.stringify(ink) === saved && writes === 0 };
}

async function cost() {
	scroller.scrollTop = scroller.scrollHeight / 2;
	const reads: number[] = [], writes: number[] = [];
	for (const samples of [reads, writes]) for (let i = 0; i < 20; i++) {
		await frames(1);
		const start = performance.now();
		if (samples === writes) viewer.style.padding = `${50 - i % 2}px ${64 - i % 2}px`;
		void scroller.scrollHeight;
		samples.push(performance.now() - start);
	}
	return { reads, writes, pages: pages.length };
}

function observeRouter(unbound: boolean) {
	const cb = controller!.router!.cb;
	const trace = { pulls: [] as number[][], releases: 0, allowances: [] as number[] };
	if (unbound) {
		delete cb.overscrollAllowancePx;
		delete cb.onOverscrollPull;
		delete cb.onOverscrollRelease;
	} else {
		const { overscrollAllowancePx, onOverscrollPull, onOverscrollRelease } = cb;
		if (overscrollAllowancePx) cb.overscrollAllowancePx = () => {
			const value = overscrollAllowancePx();
			trace.allowances.push(value);
			return value;
		};
		if (onOverscrollPull) cb.onOverscrollPull = (x, y) => {
			trace.pulls.push([x, y]);
			onOverscrollPull(x, y);
		};
		if (onOverscrollRelease) cb.onOverscrollRelease = () => {
			trace.releases++;
			onOverscrollRelease();
		};
	}
	readTrace = () => ({ ...trace, allowance: cb.overscrollAllowancePx?.() ?? 0,
		active: viewer.getAnimations().map(a => a.playState), offset: getComputedStyle(viewer).translate });
}
let readTrace: () => { pulls: number[][]; releases: number; allowances: number[]; allowance: number;
	active: AnimationPlayState[]; offset: string };

async function landing() {
	const target = pages[2]!.querySelector("span")!;
	target.style.cssText += ";top:auto;bottom:12px;left:50%";
	window.getSelection()!.selectAllChildren(target);
	target.scrollIntoView({ block: "center", inline: "center" });
	const sample = () => [scroller.scrollLeft, scroller.scrollTop, target.getBoundingClientRect().top];
	const first = sample(), after = [];
	for (let i = 0; i < 5; i++) {
		await frames(1);
		after.push(sample());
	}
	const box = target.getBoundingClientRect();
	return { first, after, visible: box.top >= 0 && box.bottom <= scroller.clientHeight };
}

async function roomed() {
	while (viewer.style.boxSizing !== "content-box") await frames(1);
}

async function layout(mode: "scrollWrapped" | "scrollHorizontal" | "scrollPage" | "spread" | "vertical") {
	viewer.className = mode === "spread" || mode === "vertical" ? "pdfViewer" : "pdfViewer " + mode;
	viewer.style.display = mode === "scrollWrapped" ? "flex" : "";
	viewer.style.flexWrap = mode === "scrollWrapped" ? "wrap" : "";
	if (mode === "spread") {
		const row = viewer.createDiv({ cls: "spread" });
		row.style.display = "flex";
		row.append(...pages);
	} else if (pages[0]!.parentElement !== viewer) {
		viewer.replaceChildren(...pages);
	}
	await frames(4);
	if (mode === "vertical") await roomed();
	const start = await at(0, 0);
	return { style: start.style, width: start.sw, height: start.sh,
		boxes: pages.map(page => {
			const { left, top, width, height } = page.getBoundingClientRect();
			return [left, top, width, height];
		}) };
}

function watchInk() {
	const page = pages[0]!;
	const selector = "canvas.handwriting-pdf-ink";
	const canvas = Array.from(page.querySelectorAll<HTMLCanvasElement>(selector))
		.find(c => c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data
			.some((v, i) => i % 4 === 3 && v > 32))!;
	let draws = 0;
	const proto = CanvasRenderingContext2D.prototype;
	for (const key of ["stroke", "fill", "drawImage", "putImageData", "fillRect", "clearRect"] as const) {
		Object.defineProperty(proto, key, { configurable: true, writable: true, value: new Proxy(proto[key], {
			apply(fn, ctx: CanvasRenderingContext2D, args) {
				if (ctx.canvas.matches(selector)) draws++;
				return Reflect.apply(fn, ctx, args);
			},
		}) });
	}
	inkSample = () => {
		const a = page.getBoundingClientRect(), b = canvas.getBoundingClientRect();
		return { page: [a.x, a.y], ink: [b.x, b.y], draws, mounted: page.contains(canvas),
			same: JSON.stringify(ink) === saved && writes === 0 };
	};
	return inkSample();
}
let inkSample: () => { page: number[]; ink: number[]; draws: number; mounted: boolean; same: boolean };

async function penDown() {
	const pane = scroller.getBoundingClientRect();
	const x = pane.left + 300, y = pane.top + 200;
	const target = document.elementFromPoint(x, y)!;
	if (!pages[0]!.contains(target)) throw new Error("the pen point is not on the first page");
	const fire = (type: string, dx: number) => target.dispatchEvent(new PointerEvent(type, {
		bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 7, isPrimary: true,
		clientX: x + dx, clientY: y, buttons: 1, button: type === "pointermove" ? -1 : 0, pressure: 0.5,
	}));
	fire("pointerdown", 0);
	for (let i = 1; i <= 4; i++) {
		await frames(1);
		fire("pointermove", 6 * i);
	}
	await frames(1);
	return !!controller!.router?.isStroking;
}

function penEnd(how: "hotkey" | "blur") {
	if (how === "hotkey") controller!.endLiveStroke(true);
	else window.dispatchEvent(new Event("blur"));
	return !!controller!.router?.isStroking;
}

function lefts() {
	const x = scroller.getBoundingClientRect().left + scroller.clientLeft;
	return pages.map(page => page.getBoundingClientRect().left - x);
}

async function penStroke(fromX: number, toX: number, y: number, extra?: number) {
	const pane = scroller.getBoundingClientRect();
	const target = document.elementFromPoint(pane.left + fromX, pane.top + y)!;
	const start = performance.now();
	let sent = 0;
	const fire = (type: string, x: number) => {
		const ev = new PointerEvent(type, {
			bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 8, isPrimary: true,
			clientX: pane.left + x, clientY: pane.top + y, buttons: type === "pointerup" ? 0 : 1,
			button: type === "pointermove" ? -1 : 0, pressure: type === "pointerup" ? 0 : 0.5,
		});
		Object.defineProperty(ev, "timeStamp", { value: start + 16 * sent++ });
		target.dispatchEvent(ev);
	};
	const before = added.length;
	fire("pointerdown", fromX);
	for (let i = 1; fromX !== toX && i <= 8; i++) {
		await frames(1);
		fire("pointermove", fromX + (toX - fromX) * i / 8);
	}
	await frames(1);
	const wet = extra === 0 ? liftPixels() : null;
	fire("pointerup", toX + (extra ?? 0));
	const first = wet && liftPixels();
	await frames(8);
	if (wet) {
		await Promise.all(viewer.getAnimations().map(a => a.finished));
		await frames(2);
	}
	const pixels = wet && first && { wet, first, rest: liftPixels() };
	return { pixels, added: added.slice(before), writes, same: JSON.stringify(ink.slice(0, ink.length - added.length)) === saved };
}

async function movePane(to: Window & typeof globalThis) {
	const root = scroller.parentElement!;
	to.document.body.appendChild(root);
	controller!.follow(to);
	await frames(3);
	const edges = controller!.pdfEdges!;
	edges.pull(-4, -4);
	const spacers = Array.from(scroller.children).filter(el => el !== viewer);
	const local = spacers.map(el => el.ownerDocument === to.document && el instanceof to.HTMLDivElement);
	edges.release();
	await Promise.all(viewer.getAnimations().map(a => a.finished));
	return local;
}

function liftPixels() {
	const page = pages[0]!, box = page.getBoundingClientRect();
	const crop = document.createElement("canvas");
	crop.width = 160;
	crop.height = 96;
	const ctx = crop.getContext("2d")!;
	for (const canvas of page.querySelectorAll<HTMLCanvasElement>("canvas.handwriting-pdf-ink")) {
		const r = canvas.getBoundingClientRect();
		if (!r.width || !r.height || getComputedStyle(canvas).opacity === "0") continue;
		ctx.drawImage(canvas, r.left - box.left - 520, r.top - box.top - 480, r.width, r.height);
	}
	const rgba = ctx.getImageData(0, 0, crop.width, crop.height).data;
	const pixels: number[] = [];
	for (let i = 3; i < rgba.length; i += 4) if (rgba[i]) pixels.push((i - 3) / 4);
	return { pixels, png: crop.toDataURL(), origin: [box.left, box.top] };
}

async function observeAdoption() {
	await Promise.all(viewer.getAnimations().map(a => a.finished));
	await frames(2);
	const before = snapshot();
	const root = scroller.parentElement!;
	document.body.appendChild(root);
	controller!.follow(window);
	const rebound = snapshot();
	const first = await nextLayout();
	await frames(4);
	await Promise.all(viewer.getAnimations().map(a => a.finished));
	await frames(2);
	return { before, rebound, first, rest: snapshot(), following: controller!.win === window,
		owner: scroller.ownerDocument === document, writes, same: JSON.stringify(ink) === saved };
}

function readBridge() {
	const b = controller!.pinchBridge as unknown as {
		readonly pending: { pageNo: string; cx: number; cy: number; ax: number; ay: number; preScale: number } | null;
		readonly owing: number;
		readonly held: boolean;
	};
	return { pending: b.pending && { ...b.pending }, owed: b.owing !== 0, held: b.held };
}

function readNib() {
	const box = controller!.frame?.boxes.find(b => b.pageNumber === 1);
	const pt = controller!.builder?.lastPoint;
	return { view: snapshot(), bridge: readBridge(), stroking: controller!.router?.isStroking,
		frameScale: controller!.frame?.scale, box: box && { ...box }, writes,
		point: pt && [pt.x, pt.y] };
}

type WheelSample = { x: number; y: number; delta: number };
async function landAndWrite(origin: ReturnType<typeof snapshot>, wheels: WheelSample[], waitForSettle: boolean, extra: number, dot: boolean) {
	await frames(2);
	scroller.addEventListener("wheel", wheel, { passive: false });
	const late = { view: snapshot(), bridge: readBridge() };
	const last = wheels.at(-1);
	if (!last) throw new Error("No wheels from the pinch bridge");
	const ratio = Math.round(Math.exp(-last.delta * 0.0035) * 125) / 125;
	size(ratio);
	const page = pages[0]!;
	scroller.scrollTo(page.offsetLeft + (last.x - origin.left) * page.offsetWidth / origin.pageWidth - last.x,
		page.offsetTop + (last.y - origin.top) * page.offsetHeight / origin.pageHeight - last.y);
	await Promise.resolve();
	const landed = { view: snapshot(), bridge: readBridge() };
	if (waitForSettle) {
		for (let i = 0; i < 120 && readBridge().owed; ++i) await frames(1);
		await frames(3);
		await Promise.all(viewer.getAnimations().map(a => a.finished));
	}
	let beforeLift: ReturnType<typeof readNib> | undefined;
	let up: [number, number] | undefined;
	window.addEventListener("pointerup", e => {
		beforeLift = readNib();
		up = [e.clientX, e.clientY];
	}, { once: true, capture: true });
	const stroke = penStroke(dot ? 208 : 160, 208, 216, extra);
	const down = readNib();
	const written = await stroke;
	const strokes = written.added.map(s => ({ page: s.page, tool: s.tool, points: s.points.map(pt => [pt.x, pt.y]) }));
	const stored = ink.slice(JSON.parse(saved).length).map(s => ({ page: s.page, tool: s.tool, points: s.points.map(pt => [pt.x, pt.y]) }));
	return { origin, wheels, late, landed, down, beforeLift, up, after: readNib(), oldUnchanged: written.same,
		writes: written.writes, strokes, stored, pixels: written.pixels };
}

let delayed: Promise<Awaited<ReturnType<typeof landAndWrite>>>;
function armViewer(waitForSettle: boolean, extra: number, dot = false) {
	const origin = snapshot();
	const wheels: WheelSample[] = [];
	scroller.removeEventListener("wheel", wheel);
	const defer = (e: WheelEvent) => {
		if (!e.ctrlKey) return;
		e.preventDefault();
		wheels.push({ x: e.clientX, y: e.clientY, delta: e.deltaY });
	};
	scroller.addEventListener("wheel", defer, { passive: false });
	delayed = new Promise((resolve, reject) => {
		window.addEventListener("touchend", () => {
			landAndWrite(origin, wheels, waitForSettle, extra, dot).then(resolve, reject);
			requestAnimationFrame(() => scroller.removeEventListener("wheel", defer));
		}, { capture: true, once: true });
	});
}

const api = {
	observeAdoption, armViewer, delayed: () => delayed,
	movePane, watchRest, resting: () => resting,
	lefts, penStroke, snapshot, firstFrame, watchLift, lifted: () => lifted, atSecondPage: () => at(0, pages[1]!.offsetTop + 400),
	penDown, penEnd, stroking: () => !!controller?.router?.isStroking, styleWrites: () => styleWrites,
	observeRouter, trace: () => readTrace(), landing, layout, watchInk, inkSample: () => inkSample(),
	rebind: async () => { controller!.unmount(); controller!.mount(); await frames(10); await roomed(); },
	open, zoom, roomed, read, at, frames, limits, spot, navigate, painted, cost,
	pan: () => panScrollLimit(controller!.scrollerSize),
	unmount: () => { controller!.unmount(); controller = undefined; },
};
declare global {
	interface Window { gapTest: typeof api; mountGapBuild?: Host }
}
window.gapTest = api;
