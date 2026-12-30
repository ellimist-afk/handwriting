import type { InkStroke } from "../ink/Stroke";
import { packPointsV2, unpackPointsV2 } from "../model/PageData";

type Samples = Pick<InkStroke, "id" | "createdAt" | "points">;

function retained(p: Samples["points"], q: Samples["points"]): boolean {
	if (!p.length) return false;
	const equal = (a: typeof p[number], b: typeof p[number]) =>
		a.x === b.x && a.y === b.y && a.t === b.t && a.pressure === b.pressure;
	if (p.length <= 2) return p.some(a => q.some(b => equal(a, b)));
	const inner = p.slice(1, -1);
	for (let i = 0; i + inner.length <= q.length; i++) {
		if (inner.every((a, j) => equal(a, q[i + j]!))) return true;
	}
	return false;
}

export function pieceParents(held: readonly Samples[], live: readonly InkStroke[]): Map<string, string> {
	const parents = new Map<string, string>();
	const ids = new Set(live.map(s => s.id));
	if (!held.some(s => !ids.has(s.id))) return parents;
	const known = new Set(held.map(s => s.id));
	const byTime = new Map<number, Samples[]>();
	for (const s of held) {
		const batch = byTime.get(s.createdAt);
		if (batch) batch.push(s);
		else byTime.set(s.createdAt, [s]);
	}
	const saved = new Map<Samples, Samples["points"]>();
	function points(s: Samples) {
		const prior = saved.get(s);
		if (prior) return prior;
		const exact = unpackPointsV2(packPointsV2(s.points));
		saved.set(s, exact);
		return exact;
	}
	for (const piece of live) {
		if (known.has(piece.id)) continue;
		let match: Samples | undefined;
		for (const s of byTime.get(piece.createdAt) ?? []) {
			if (!retained(points(piece), points(s))) continue;
			if (match || ids.has(s.id)) { match = undefined; break; }
			match = s;
		}
		if (match) parents.set(piece.id, match.id);
	}
	return parents;
}
