import HandwritingPlugin from "../../src/main";
import { setInkSizeMult, setInlineTool } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { setInkColorHex } from "../../src/ink/InkColor";
import type { InkStroke, InkTool } from "../../src/ink/Stroke";
import { setSlidesInk } from "../../src/slides/SlidesInkSurface";
import {
	closestInColumn,
	drawMarks,
	frames,
	gesture,
	installHostDom,
	line,
	sample,
	type Marks,
	type Order,
	type Pt,
} from "./penMarks";

installHostDom();

export const SLIDE_BG = "#1e1e1e";
const SOURCE = "slide 0\n\n---\n\nslide 1";

interface Scheduled {
	id: string;
	strokes: InkStroke[];
}

let scheduled: Scheduled[] = [];
let started = false;

function buildDeck(): { container: HTMLElement; slides: HTMLElement } {
	document.querySelectorAll(".slides-container").forEach((el) => el.remove());
	const container = document.body.appendChild(document.createElement("div"));
	container.className = "slides-container";
	container.style.cssText = `position:absolute;left:31px;top:27px;width:1000px;height:760px;background:${SLIDE_BG};`;
	const reveal = container.appendChild(document.createElement("div"));
	reveal.className = "reveal";
	reveal.style.cssText = "position:relative;width:100%;height:100%;overflow:hidden;";
	const slides = reveal.appendChild(document.createElement("div"));
	slides.className = "slides";
	slides.style.cssText =
		"position:absolute;left:20px;top:30px;width:960px;height:700px;transform:scale(1);transform-origin:0 0;";
	for (let i = 0; i < 2; i++) {
		const s = slides.appendChild(document.createElement("section"));
		s.textContent = `slide ${i}`;
		s.style.cssText = `position:absolute;left:0;top:0;width:960px;color:#8a8a8a;font:32px monospace;${i === 0 ? "" : "display:none;"}`;
		if (i === 0) s.classList.add("present");
	}
	return { container, slides };
}

function startProductionSlidesInk(): void {
	if (started) return;
	started = true;
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "slides-nib-page" };
	plugin.app = {
		workspace: { getActiveFile: () => ({ path: "Deck.md" }) },
		vault: {
			getFileByPath: (path: string) => ({ path }),
			cachedRead: async () => SOURCE,
		},
	};
	plugin.notePageId = () => "deck-page";
	plugin.claimNotePageId = async (_path: string, proposed: string) => ({ pageId: proposed });
	plugin.store = {
		load: async () => null,
		schedule: (id: string, page: { strokes: InkStroke[] }) => {
			scheduled.push({ id, strokes: JSON.parse(JSON.stringify(page.strokes)) as InkStroke[] });
		},
		saveNow: async (id: string, page: { strokes: InkStroke[] }) => {
			scheduled.push({ id, strokes: JSON.parse(JSON.stringify(page.strokes)) as InkStroke[] });
		},
	};
	(plugin as unknown as { startSlidesInk(): void }).startSlidesInk();
}

async function mount(): Promise<{ slides: HTMLElement; reveal: HTMLElement }> {
	setSlidesInk(false);
	started = false;
	scheduled = [];
	const { container, slides } = buildDeck();
	startProductionSlidesInk();
	await frames(10);
	await new Promise((r) => setTimeout(r, 50));
	await frames(4);
	return { slides, reveal: container.querySelector<HTMLElement>(".reveal")! };
}

export interface NibRow {
	tool: InkTool;
	mult: number;
	pressure: number;
	y: number;
	paintedCss: number;
}

export interface NibRun {
	rows: NibRow[];
	stored: Array<Pick<InkStroke, "tool" | "color" | "width">>;
	k: number;
	committedFound: boolean;
}

const HEX: Record<InkTool, string> = { pen: "#e6e6e6", highlighter: "#4cc9f0" };

function thicknessAt(canvas: HTMLCanvasElement, x: number, y: number): number {
	const r = canvas.getBoundingClientRect();
	const bx = Math.floor(((x - r.left) * canvas.width) / r.width);
	const by = Math.floor(((y - r.top) * canvas.height) / r.height);
	const g = canvas.getContext("2d")!;
	const span = Math.ceil((60 * canvas.height) / r.height);
	const col = g.getImageData(bx, Math.max(0, by - span), 1, 2 * span + 1).data;
	const at = (i: number): number => col[i * 4 + 3]!;
	const mid = Math.min(span, by);
	if (at(mid) < 128) return 0;
	let top = mid;
	while (top > 0 && at(top - 1) >= 128) top--;
	let bottom = mid;
	while (bottom < 2 * span && at(bottom + 1) >= 128) bottom++;
	return ((bottom - top + 1) * r.height) / canvas.height;
}

async function nibRun(): Promise<NibRun> {
	const { slides, reveal } = await mount();
	setPenInk(true);
	const rect = slides.getBoundingClientRect();
	const k = rect.width / slides.clientWidth;
	const rows: NibRow[] = [];
	let pid = 900;
	const columns: Array<{ tool: InkTool; x0: number }> = [
		{ tool: "pen", x0: rect.left + 60 },
		{ tool: "highlighter", x0: rect.left + 380 },
	];
	for (const { tool, x0 } of columns) {
		let y = rect.top + 110;
		for (const mult of [1, 2, 4]) {
			for (const pressure of [0.5, 1]) {
				setInlineTool(tool);
				setInkColorHex(tool, HEX[tool]);
				setInkSizeMult(tool, mult);
				await gesture(line({ x: x0, y }, { x: x0 + 240, y }, 5), ++pid, pressure);
				rows.push({ tool, mult, pressure, y, paintedCss: 0 });
				y += 80;
			}
		}
	}
	setInlineTool("pen");
	setInkSizeMult("pen", 1);
	setInkSizeMult("highlighter", 1);
	await frames(8);
	const committed = reveal.querySelector<HTMLCanvasElement>("canvas.handwriting-slides-ink");
	if (committed) {
		for (let i = 0; i < rows.length; i++) {
			const col = columns.find((c) => c.tool === rows[i]!.tool)!;
			const backing = rows[i]!.tool === "highlighter"
				? reveal.querySelector<HTMLCanvasElement>("canvas.handwriting-slides-highlight")!
				: committed;
			rows[i]!.paintedCss = thicknessAt(backing, col.x0 + 120, rows[i]!.y);
		}
	}
	const last = scheduled[scheduled.length - 1];
	return {
		rows,
		stored: (last?.strokes ?? []).map((s) => ({ tool: s.tool, color: s.color, width: s.width })),
		k,
		committedFound: committed !== null,
	};
}

export interface SlidesScene {
	marks: Marks;
	clip: { x: number; y: number; width: number; height: number };
	storedTools: InkTool[];
}

async function slidesScene(opts: { order: Order; penHex: string }): Promise<SlidesScene> {
	const { slides } = await mount();
	setPenInk(true);
	setInkSizeMult("pen", 4);
	setInkSizeMult("highlighter", 2);
	const r = slides.getBoundingClientRect();
	const c: Pt = { x: r.left + 360, y: r.top + 300 };
	const marks = await drawMarks(c, opts.order, opts.penHex, 1200);
	setInkSizeMult("pen", 1);
	setInkSizeMult("highlighter", 1);
	const box = document.querySelector<HTMLElement>(".slides-container")!.getBoundingClientRect();
	const last = scheduled[scheduled.length - 1];
	return {
		marks,
		clip: { x: box.left, y: box.top, width: box.width, height: box.height },
		storedTools: (last?.strokes ?? []).map((s) => s.tool),
	};
}

(window as unknown as { __nib: unknown }).__nib = { nibRun, slidesScene };
(window as unknown as { __hl: unknown }).__hl = { sample, closestInColumn };
