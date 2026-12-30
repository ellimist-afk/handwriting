import { pointSegmentDistSq } from "../ink/Eraser";
import type { InkPoint, InkStroke } from "../ink/Stroke";

export function sameInk(a: InkStroke, b: InkStroke): boolean {
	return a.color === b.color && a.width === b.width && a.tool === b.tool &&
		a.widthMode === b.widthMode && a.pressureProfile === b.pressureProfile &&
		a.pressureSensitivity === b.pressureSensitivity && a.gen === b.gen && a.device === b.device &&
		a.createdAt === b.createdAt && a.points.length === b.points.length && a.points.every((p, i) => {
			const q = b.points[i]!;
			return p.x === q.x && p.y === q.y && p.pressure === q.pressure && p.t === q.t &&
				p.tiltX === q.tiltX && p.tiltY === q.tiltY;
		});
}

export function cutClashes(
	base: ReadonlyMap<string, InkStroke>, page: readonly InkStroke[], ours: ReadonlyMap<string, InkStroke>,
	inserted: boolean, changed?: (id: string) => boolean | undefined,
): boolean {
	if (!page.some((s) => !base.has(s.id))) return false;
	const pageIds = new Set(page.map((s) => s.id));
	return [...base].some(([id, before]) => {
		if (pageIds.has(id)) return false;
		const local = ours.get(id);
		return local ? !sameInk(before, local) || !!changed?.(id) : inserted;
	});
}

const NEAR = 0.05;

export function cutLineOf(piece: InkStroke, lines: readonly InkStroke[]): InkStroke | undefined {
	const lifted = lines.filter((l) => l.id !== piece.id && l.createdAt === piece.createdAt && l.tool === piece.tool);
	return lifted.find((l) => liesOn(piece, l)) ?? lifted.find((l) => holdsRunOf(piece, l));
}

export function sharedLines(kept: readonly InkStroke[], taken: readonly InkStroke[]): Array<[InkStroke, InkStroke]> {
	const pairs: Array<[InkStroke, InkStroke]> = [];
	const over = (s: InkStroke, l: InkStroke): boolean => liesOn(s, l) || liesOn(l, s) || (endStandsOn(s, l) && endStandsOn(l, s));
	const copies = (a: InkStroke, b: InkStroke): boolean => sameSamples(a, b) || sharesSamples(a, b);
	const apart = (s: InkStroke, l: InkStroke): boolean => !sameSamples(s, l) && sharesSamples(s, l) &&
		!pairs.some(([a, b]) => (a === s && copies(b, l)) || (b === l && copies(a, s)));
	for (const ofOneLine of [over, apart]) {
		for (const s of kept) {
			for (const l of taken) if (s.createdAt === l.createdAt && s.tool === l.tool && ofOneLine(s, l)) pairs.push([s, l]);
		}
	}
	return pairs;
}

function liesOn(piece: InkStroke, line: InkStroke): boolean {
	const q = line.points;
	return piece.points.length > 0 && piece.points.every((p) => q.some((a, i) => {
		const b = q[i + 1] ?? a;
		return pointSegmentDistSq(p.x, p.y, a.x, a.y, b.x, b.y) <= NEAR * NEAR;
	}));
}

function endStandsOn(piece: InkStroke, line: InkStroke): boolean {
	return [piece.points[0], piece.points[piece.points.length - 1]].some((p) => p && line.points.some((a, i) => {
		const b = line.points[i + 1];
		return b && between(p, a, b) && pointSegmentDistSq(p.x, p.y, a.x, a.y, b.x, b.y) <= NEAR * NEAR;
	}));
}

const same = (a: InkPoint, b: InkPoint): boolean => a.t === b.t && a.pressure === b.pressure;

const sameSamples = (a: InkStroke, b: InkStroke): boolean =>
	a.points.length === b.points.length && a.points.every((s, i) => same(s, b.points[i]!));

function between(s: InkPoint, a: InkPoint, b: InkPoint): boolean {
	const within = (n: number, x: number, y: number, slack: number): boolean => n >= Math.min(x, y) - slack && n <= Math.max(x, y) + slack;
	return within(s.t, a.t, b.t, 1) && within(s.pressure, a.pressure, b.pressure, 0.0011);
}

function sharesSamples(a: InkStroke, b: InkStroke): boolean {
	return holdsRunOf(a, b) || holdsRunOf(b, a) ||
		a.points.slice(1, -1).some((p) => b.points.slice(1, -1).some((q) => same(p, q)));
}

function holdsRunOf(piece: InkStroke, line: InkStroke): boolean {
	const p = piece.points, q = line.points;
	if (p.length < 2 || q.length < 2 || sameSamples(piece, line)) return false;
	const inner = p.slice(1, -1);
	for (let k = 1; k + inner.length < q.length; k++) {
		const end = k + inner.length;
		if (inner.every((s, j) => same(s, q[k + j]!)) && between(p[0]!, q[k - 1]!, q[k]!) && between(p[p.length - 1]!, q[end - 1]!, q[end]!)) return true;
	}
	return false;
}
