interface CensusRow {
	idx: number;
	desc: string;
	rect: string;
	z: string;
	position: string;
	opacity: string;
	background: string;
	pointerEvents: string;
	mixBlendMode: string;
	contain: string;
	isHandwriting: boolean;
	afterHandwriting: boolean;
}

function describe(el: Element): string {
	const cls =
		typeof el.className === "string" && el.className
			? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".")
			: "";
	const id = el.id ? `#${el.id}` : "";
	return `${el.tagName.toLowerCase()}${id}${cls}`;
}

export interface ProbeBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

interface RemoteLike {
	getCurrentWebContents?: () => {
		capturePage?: (rect: { x: number; y: number; width: number; height: number }) => Promise<{
			getSize(): { width: number; height: number };
			getBitmap(): Uint8Array;
		}>;
	};
}

export function regionCensus(
	box: ProbeBox,
	handwritingContainer: Element | null,
	liveContainers: Element[] = []
): string {
	const rows: CensusRow[] = [];
	const all = document.querySelectorAll("*");
	let handwritingSeen = false;
	let handwritingContainers = 0;
	let handwritingCanvases = 0;
	let ghostContainers = 0;
	let idx = 0;
	const liveSet = new Set(liveContainers);
	for (const el of Array.from(all)) {
		const isContainer = el.classList?.contains("handwriting-ink-overlay") || liveSet.has(el);
		if (isContainer) {
			handwritingContainers++;
			if (!liveSet.has(el)) ghostContainers++;
			handwritingCanvases += el.querySelectorAll(":scope > canvas").length;
		}
		const r = el.getBoundingClientRect();
		if (r.width === 0 || r.height === 0) continue;
		if (r.right < box.x || r.left > box.x + box.w || r.bottom < box.y || r.top > box.y + box.h) {
			continue;
		}
		const isHandwriting = el === handwritingContainer || (handwritingContainer?.contains(el) ?? false);
		if (isHandwriting) handwritingSeen = true;
		const cs = getComputedStyle(el);
		if (cs.display === "none" || cs.visibility === "hidden") continue;
		rows.push({
			idx: idx++,
			desc: describe(el),
			rect: `${r.left.toFixed(0)},${r.top.toFixed(0)} ${r.width.toFixed(0)}x${r.height.toFixed(0)}`,
			z: cs.zIndex,
			position: cs.position,
			opacity: cs.opacity,
			background: cs.backgroundColor,
			pointerEvents: cs.pointerEvents,
			mixBlendMode: cs.mixBlendMode,
			contain: cs.contain,
			isHandwriting,
			afterHandwriting: handwritingSeen && !isHandwriting,
		});
	}
	const suspects = rows.filter(
		(r) =>
			r.afterHandwriting &&
			r.background !== "rgba(0, 0, 0, 0)" &&
			r.background !== "transparent" &&
			Number.parseFloat(r.opacity) > 0
	);
	const lines = [
		`Handwriting region census: box (${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.w.toFixed(0)}x${box.h.toFixed(0)}), ${rows.length} intersecting element(s)`,
		`handwriting containers in document: ${handwritingContainers} (${liveContainers.length} live, ${ghostContainers} unregistered)   handwriting canvases: ${handwritingCanvases}` +
			(ghostContainers > 0 || handwritingCanvases > 5 * Math.max(1, handwritingContainers)
				? "   *** GHOST OVERLAY SUSPECTED ***"
				: ""),
		suspects.length > 0
			? `*** ${suspects.length} element(s) AFTER the Handwriting container in paint order with a non-transparent background: occluder candidates ***`
			: "no non-transparent element paints after the Handwriting container in this box",
		"",
		"paint order (document order; later = on top within same stacking context):",
	];
	for (const r of rows) {
		lines.push(
			`  ${String(r.idx).padStart(3)} ${r.isHandwriting ? "[HANDWRITING] " : r.afterHandwriting ? "[AFTER] " : "        "}${r.desc}` +
				`  rect[${r.rect}] z=${r.z} pos=${r.position} op=${r.opacity} bg=${r.background} pe=${r.pointerEvents}` +
				(r.mixBlendMode !== "normal" ? ` blend=${r.mixBlendMode}` : "") +
				(r.contain !== "none" ? ` contain=${r.contain}` : "")
		);
	}
	return lines.join("\n");
}

export function parseHexColor(hex: string): [number, number, number] | null {
	const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
	if (!m) return null;
	const s = m[1]!;
	if (s.length === 3) {
		return [
			parseInt(s[0]! + s[0]!, 16),
			parseInt(s[1]! + s[1]!, 16),
			parseInt(s[2]! + s[2]!, 16),
		];
	}
	return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

export async function capturePresented(
	box: ProbeBox,
	inkRGB?: [number, number, number] | null,
	win: Window = window
): Promise<{
	ok: boolean;
	detail: string;
	presentedPx: number;
	inkMatchedPx: number;
	sampledPx: number;
}> {
	try {
		const req = (win as { require?: (m: string) => unknown }).require;
		if (!req && win !== window) {
			return { ok: false, detail: "popout capture unavailable", presentedPx: 0, inkMatchedPx: 0, sampledPx: 0 };
		}
		if (!req) {
			return { ok: false, detail: "require unavailable (not an Electron renderer)", presentedPx: 0, inkMatchedPx: 0, sampledPx: 0 };
		}
		const electron = req("electron") as
			| { remote?: RemoteLike; webFrame?: { getZoomFactor?: () => number } }
			| undefined;
		const remote =
			electron?.remote ??
			(() => {
				try {
					return req("@electron/remote") as RemoteLike;
				} catch {
					return null;
				}
			})();
		const wc = remote?.getCurrentWebContents?.();
		if (!wc?.capturePage) {
			return { ok: false, detail: "capturePage unavailable (no remote webContents)", presentedPx: 0, inkMatchedPx: 0, sampledPx: 0 };
		}
		const zf = electron?.webFrame?.getZoomFactor?.();
		const zoom = typeof zf === "number" && Number.isFinite(zf) && zf > 0 ? zf : 1;
		const rect = {
			x: Math.max(0, Math.round(box.x * zoom)),
			y: Math.max(0, Math.round(box.y * zoom)),
			width: Math.max(1, Math.round(box.w * zoom)),
			height: Math.max(1, Math.round(box.h * zoom)),
		};
		const image = await wc.capturePage(rect);
		const size = image.getSize();
		const buf: Uint8Array = image.getBitmap();
		const w = size.width;
		const h = size.height;
		if (!buf || buf.length < w * h * 4) {
			return { ok: false, detail: `empty capture (${w}x${h})`, presentedPx: 0, inkMatchedPx: 0, sampledPx: 0 };
		}
		const corner = (x: number, y: number) => {
			const i = (y * w + x) * 4;
			return [buf[i]!, buf[i + 1]!, buf[i + 2]!] as const;
		};
		const corners = [corner(0, 0), corner(w - 1, 0), corner(0, h - 1), corner(w - 1, h - 1)];
		const near = (a: readonly number[], b: readonly number[]) =>
			Math.abs(a[0]! - b[0]!) <= 40 && Math.abs(a[1]! - b[1]!) <= 40 && Math.abs(a[2]! - b[2]!) <= 40;
		const agree = corners.map((c) => corners.filter((d) => near(c, d)).length);
		const bg = corners[agree.indexOf(Math.max(...agree))]!;
		let presented = 0;
		let inkMatched = 0;
		const total = w * h;
		for (let i = 0; i < total; i++) {
			const o = i * 4;
			const b = buf[o]!;
			const g = buf[o + 1]!;
			const r = buf[o + 2]!;
			if (Math.abs(b - bg[0]) > 40 || Math.abs(g - bg[1]) > 40 || Math.abs(r - bg[2]) > 40) {
				presented++;
			}
			if (
				inkRGB &&
				Math.abs(r - inkRGB[0]) < 60 &&
				Math.abs(g - inkRGB[1]) < 60 &&
				Math.abs(b - inkRGB[2]) < 60
			) {
				inkMatched++;
			}
		}
		return {
			ok: true,
			detail: `capture ${w}x${h} device px, bg(BGR)=(${bg[0]},${bg[1]},${bg[2]}), corners=${corners
				.map((c) => `(${c[0]},${c[1]},${c[2]})`)
				.join(" ")}` + (inkRGB ? `, ink RGB target (${inkRGB[0]},${inkRGB[1]},${inkRGB[2]})` : ""),
			presentedPx: presented,
			inkMatchedPx: inkMatched,
			sampledPx: total,
		};
	} catch (err) {
		return { ok: false, detail: `capture failed: ${String(err)}`, presentedPx: 0, inkMatchedPx: 0, sampledPx: 0 };
	}
}
