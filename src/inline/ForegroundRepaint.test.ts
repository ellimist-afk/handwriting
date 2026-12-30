import { beforeEach, describe, expect, it } from "vitest";
import mainSrc from "../main.ts?raw";
import onloadSrc from "../PluginOnload.ts?raw";
import { codeOnly } from "../CodeOnly";
import {
	FOREGROUND_EVENTS,
	ForegroundHost,
	armForegroundRepaint,
} from "./ForegroundRepaint";

class FakeTarget {
	readonly listeners = new Map<string, Set<() => void>>();

	addEventListener(type: string, fn: () => void): void {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(fn);
	}

	removeEventListener(type: string, fn: () => void): void {
		this.listeners.get(type)?.delete(fn);
	}

	fire(type: string): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
	}

	count(type: string): number {
		return this.listeners.get(type)?.size ?? 0;
	}

	get total(): number {
		let n = 0;
		for (const set of this.listeners.values()) n += set.size;
		return n;
	}
}

class FakeDoc extends FakeTarget {
	visibilityState = "visible";
}

class FakeWin extends FakeTarget {
	readonly timers = new Map<number, () => void>();
	private next = 1;
	cleared = 0;

	setTimeout(fn: () => void, _ms: number): number {
		const id = this.next++;
		this.timers.set(id, fn);
		return id;
	}

	clearTimeout(id: number): void {
		if (this.timers.delete(id)) this.cleared++;
	}

	get pending(): number {
		return this.timers.size;
	}

	flush(): void {
		const due = [...this.timers.entries()];
		this.timers.clear();
		for (const [, fn] of due) fn();
	}
}

describe("armForegroundRepaint", () => {
	let doc: FakeDoc;
	let win: FakeWin;
	let host: ForegroundHost;
	let repaints: number;

	beforeEach(() => {
		doc = new FakeDoc();
		win = new FakeWin();
		host = { doc, win, isMobileApp: true };
		repaints = 0;
	});

	const arm = () => armForegroundRepaint(host, () => void repaints++);

	it("registers exactly the three foreground events, one listener each", () => {
		arm();
		expect(doc.count("visibilitychange")).toBe(1);
		expect(win.count("pageshow")).toBe(1);
		expect(win.count("focus")).toBe(1);
		expect(doc.total + win.total).toBe(FOREGROUND_EVENTS.length);
	});

	it("coalesces three events in one tick into a single repaint", () => {
		arm();
		doc.visibilityState = "visible";
		doc.fire("visibilitychange");
		win.fire("pageshow");
		win.fire("focus");
		expect(repaints).toBe(0);
		expect(win.pending).toBe(1);
		win.flush();
		expect(repaints).toBe(1);
	});

	it("repaints again on the NEXT foreground, not only the first", () => {
		arm();
		doc.fire("visibilitychange");
		win.flush();
		win.fire("focus");
		win.flush();
		expect(repaints).toBe(2);
	});

	it("does not repaint on the hidden edge", () => {
		arm();
		doc.visibilityState = "hidden";
		doc.fire("visibilitychange");
		expect(win.pending).toBe(0);
		win.flush();
		expect(repaints).toBe(0);
	});

	it("removes every listener on teardown", () => {
		const off = arm();
		off();
		expect(doc.total).toBe(0);
		expect(win.total).toBe(0);
		doc.fire("visibilitychange");
		win.fire("pageshow");
		win.fire("focus");
		win.flush();
		expect(repaints).toBe(0);
	});

	it("drops a coalescing timer that has not fired when it is torn down", () => {
		const off = arm();
		win.fire("focus");
		expect(win.pending).toBe(1);
		off();
		expect(win.cleared).toBe(1);
		expect(win.pending).toBe(0);
		win.flush();
		expect(repaints).toBe(0);
	});

	it("never repaints after teardown even if the timer somehow runs", () => {
		const off = arm();
		win.fire("pageshow");
		const [fn] = [...win.timers.values()];
		off();
		fn?.();
		expect(repaints).toBe(0);
	});
});

describe("armForegroundRepaint: gated on isMobileApp", () => {
	it("adds no listener at all when the platform reads as desktop", () => {
		const doc = new FakeDoc();
		const win = new FakeWin();
		const teardown = armForegroundRepaint({ doc, win, isMobileApp: false }, () => {});
		expect(doc.total).toBe(0);
		expect(win.total).toBe(0);
		expect(() => teardown()).not.toThrow();
	});

	it("registers the three foreground events when the platform reads as mobile", () => {
		const doc = new FakeDoc();
		const win = new FakeWin();
		armForegroundRepaint({ doc, win, isMobileApp: true }, () => {});
		expect(doc.total + win.total).toBe(FOREGROUND_EVENTS.length);
	});
});

describe("main.ts arms the foreground repaint", () => {
	const mainCode = codeOnly([mainSrc, onloadSrc].join("\n"));

	it("registers it exactly once, through `register` so unload takes it back", () => {
		const calls = mainCode.match(/armForegroundRepaint\(/g) ?? [];
		expect(calls).toHaveLength(1);
		expect(mainCode).toMatch(/this\.register\(\s*armForegroundRepaint\(/);
	});

	it("repaints every surface, not just the focused one", () => {
		expect(mainCode).toMatch(
			/armForegroundRepaint\([\s\S]{0,200}?repaintAllInkOverlays\(\)/
		);
	});

	it("gates registration on Platform.isMobileApp", () => {
		expect(mainCode).toMatch(
			/armForegroundRepaint\([\s\S]{0,200}?isMobileApp:\s*Platform\.isMobileApp/
		);
	});
});
