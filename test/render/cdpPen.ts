import type { CDPSession } from "playwright";

export interface PenOptions { pressure?: number; tiltX?: number; tiltY?: number }

const base = (o?: PenOptions) => ({ pointerType: "pen" as const, tiltX: o?.tiltX ?? 0, tiltY: o?.tiltY ?? 0 });

export async function penPress(cdp: CDPSession, x: number, y: number, o?: PenOptions): Promise<void> {
	await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1, force: o?.pressure ?? 0.5, ...base(o) });
}

export async function penMove(cdp: CDPSession, x: number, y: number, o?: PenOptions): Promise<void> {
	await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1, force: o?.pressure ?? 0.5, ...base(o) });
}

export async function penRelease(cdp: CDPSession, x: number, y: number): Promise<void> {
	await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1, force: 0, ...base() });
}

export function linePoints(a: { x: number; y: number }, b: { x: number; y: number }, n: number): { x: number; y: number }[] {
	return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n }));
}

export async function penStroke(cdp: CDPSession, points: { x: number; y: number }[], o?: PenOptions & { between?: (i: number) => Promise<void> }): Promise<void> {
	if (points.length < 2) throw new Error("penStroke needs at least two points");
	const first = points[0]!, last = points[points.length - 1]!;
	await penPress(cdp, first.x, first.y, o);
	try {
		for (let i = 1; i < points.length; i++) {
			const p = points[i]!;
			await penMove(cdp, p.x, p.y, o);
			if (o?.between) await o.between(i);
		}
	} finally {
		await penRelease(cdp, last.x, last.y);
	}
}
