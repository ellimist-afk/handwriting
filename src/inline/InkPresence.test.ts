import { describe, expect, it } from "vitest";
import { InlineInkStore, InlineInkHost } from "./InlineInkStore";
import { PageData, ParseResult, emptyPage } from "../model/PageData";
import { InkStroke } from "../ink/Stroke";

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 0, y: 0, pressure: 0.5, t: 0 },
			{ x: 10, y: 0, pressure: 0.5, t: 8 },
		],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
		createdAt: 0,
	} as InkStroke;
}

function inkedPage(id: string): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = [stroke("s1")];
	return p;
}

function ok(data: PageData): ParseResult {
	return { data, recovered: false, damaged: false } as ParseResult;
}

class FakeHost implements InlineInkHost {
	ids = new Map<string, string>();
	sidecars = new Map<string, ParseResult>();
	reads: string[] = [];
	gate: (() => void) | null = null;
	readPageId(path: string): string | null {
		this.reads.push(path);
		return this.ids.get(path) ?? null;
	}
	async claimId(_path: string, proposedId: string): Promise<{ pageId: string }> {
		return { pageId: proposedId };
	}
	async loadSidecar(pageId: string): Promise<ParseResult | null> {
		if (this.gate) await new Promise<void>((r) => (this.gate = r));
		return this.sidecars.get(pageId) ?? null;
	}
	scheduleSidecar(): void {}
	notify(): void {}
}

describe("InlineInkStore.inkPresence", () => {
	it('an unread note that HAS a sidecar is "unknown", not "none"', async () => {
		const store = new InlineInkStore();
		const host = new FakeHost();
		host.ids.set("inked.md", "p1");
		host.sidecars.set("p1", ok(inkedPage("p1")));
		store.attachHost(host);

		expect(store.hasInk("inked.md")).toBe(false);
		expect(store.inkPresence("inked.md")).toBe("unknown");

		await store.ensureLoaded("inked.md");

		expect(store.inkPresence("inked.md")).toBe("ink");
	});

	it('an unclaimed note is certainly "none" off metadata alone, with no file read', async () => {
		const store = new InlineInkStore();
		const host = new FakeHost();
		store.attachHost(host);

		expect(store.inkPresence("plain.md")).toBe("none");
		expect(host.reads).toEqual(["plain.md"]);
	});

	it('a loaded note whose sidecar held nothing is "none"', async () => {
		const store = new InlineInkStore();
		const host = new FakeHost();
		host.ids.set("empty.md", "p2");
		store.attachHost(host);

		await store.ensureLoaded("empty.md");

		expect(store.inkPresence("empty.md")).toBe("none");
	});

	it('a load still in flight is "unknown"', async () => {
		const store = new InlineInkStore();
		const host = new FakeHost();
		host.ids.set("slow.md", "p3");
		host.sidecars.set("p3", ok(inkedPage("p3")));
		host.gate = () => undefined;
		store.attachHost(host);

		const loading = store.ensureLoaded("slow.md");
		expect(store.inkPresence("slow.md")).toBe("unknown");

		host.gate?.();
		await loading;

		expect(store.inkPresence("slow.md")).toBe("ink");
	});

	it('session strokes answer "ink" whether or not anything is persisted', () => {
		const store = new InlineInkStore();
		store.attachHost(new FakeHost());
		store.commit("fresh.md", stroke("live"));

		expect(store.inkPresence("fresh.md")).toBe("ink");
	});

	it('with no host the session is the whole truth, so empty is "none"', () => {
		const store = new InlineInkStore();

		expect(store.inkPresence("anything.md")).toBe("none");
	});

	it("hasInk is left exactly as it was - no guessing in either direction", () => {
		const store = new InlineInkStore();
		const host = new FakeHost();
		host.ids.set("inked.md", "p1");
		host.sidecars.set("p1", ok(inkedPage("p1")));
		store.attachHost(host);

		expect(store.hasInk("inked.md")).toBe(false);
	});
});
