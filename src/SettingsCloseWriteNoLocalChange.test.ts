import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HandwritingPlugin from "./main";
import { FakeAdapter } from "./persistence/FakeAdapter";
import { PageStore } from "./persistence/PageStore";

async function device() {
	const adapter = new FakeAdapter();
	const p = Object.create(HandwritingPlugin.prototype) as Record<string, any>;
	p.disk = { hideStatusBarOnInkedNotes: false };
	p.writes = 0;
	p.loadData = () => Promise.resolve(JSON.parse(JSON.stringify(p.disk)));
	p.saveData = (d: unknown) => {
		p.writes++;
		p.disk = JSON.parse(JSON.stringify(d));
		return Promise.resolve();
	};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = new PageStore({ vault: { adapter } } as never);
	p.pdfStore = { attachHost: () => {} };
	p.app = { workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} }, vault: { adapter } };
	p.manifest = { version: "1.4.22", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = () => {};
	p.applyBooxMode = () => {};
	p.refreshHeaderActions = () => {};
	p.applyStatusBarVisibility = () => {};
	p.applyGatedCommandRegistration = () => {};
	p.gatedCommandDefs = new Map();
	await p.loadSettings();
	return p;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("document", { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } });
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("the save at hide when another device changed a setting", () => {
	it("this device changed nothing: nothing is written and the synced value stays", async () => {
		const p = await device();
		p.disk = { ...p.disk, hideStatusBarOnInkedNotes: true };
		p.settingsDirty = true;
		const before = p.writes;

		await p.flushSettings(true);

		expect(p.writes - before, "a write with no change of this device's own").toBe(0);
		expect(p.disk.hideStatusBarOnInkedNotes, "the synced value was put back").toBe(true);
		expect(p.settingsDirty, "nothing is owed, so nothing stays marked unsaved").toBe(false);
	});

	it("this device changed a setting: it is written", async () => {
		const p = await device();
		p.settings.penReticle = !p.settings.penReticle;
		p.settingsDirty = true;

		await p.flushSettings(true);

		expect(p.disk.penReticle).toBe(p.settings.penReticle);
	});
});

describe("the save at hide while an earlier save still waits on its read", () => {
	it("a board's first owners row is written at hide, in one write with nothing awaited first", async () => {
		const p = await device();
		const before = p.writes;
		p.loadData = () => new Promise(() => {});
		p.settings.boardOwners["k.board"] = "Ideas.canvas";
		p.saveSettingsNow();
		expect(p.writes - before, "the save started at the stroke still waits on its read").toBe(0);

		void p.flushSettings(true);

		expect(p.writes - before, "one write at hide").toBe(1);
		expect(p.disk.boardOwners).toEqual({ "k.board": "Ideas.canvas" });
	});
});

function slowWrites(p: Record<string, any>) {
	const out = { inFlight: 0, most: 0, waiting: [] as Array<() => void> };
	p.saveData = (d: unknown) => {
		p.writes++;
		out.inFlight++;
		out.most = Math.max(out.most, out.inFlight);
		const body = JSON.parse(JSON.stringify(d));
		return new Promise<void>((resolve) => {
			out.waiting.push(() => {
				p.disk = body;
				out.inFlight--;
				resolve();
			});
		});
	};
	return out;
}

async function settle() {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

describe("data.json is never written twice at once, a hide's save included", () => {
	it("a hide while a save waits on its read, then the read lands: one write at a time, and once the hide's write lands the save reads again and data.json keeps the owners row", async () => {
		const p = await device();
		const w = slowWrites(p);
		const reads: Array<() => void> = [];
		p.loadData = () => new Promise((resolve) => reads.push(() => resolve(JSON.parse(JSON.stringify(p.disk)))));
		p.settings.boardOwners["k.board"] = "Ideas.canvas";
		p.saveSettingsNow();
		void p.flushSettings(true);
		reads[0]?.();
		await settle();
		expect(w.most, "data.json writes in flight at once").toBe(1);
		w.waiting.shift()?.();
		await settle();
		expect(reads.length, "the save's reads: it read again after the hide's write landed").toBe(2);
		reads[1]?.();
		await settle();
		w.waiting.shift()?.();
		await settle();
		expect(w.most, "data.json writes in flight at once").toBe(1);
		expect(p.disk.boardOwners, "data.json once every write landed").toEqual({ "k.board": "Ideas.canvas" });
	});

	it("a hide while an earlier save is already writing: the hide's changes are written after it, never beside it, and data.json ends with the owners row", async () => {
		const p = await device();
		const w = slowWrites(p);
		p.settings.penReticle = !p.settings.penReticle;
		p.saveSettingsNow();
		await settle();
		expect(w.inFlight, "premise: the first save is writing").toBe(1);
		p.settings.boardOwners["k.board"] = "Ideas.canvas";
		p.saveSettingsNow();
		void p.flushSettings(true);
		await settle();
		expect(w.most, "data.json writes in flight at once").toBe(1);
		for (let i = 0; i < 5 && w.waiting.length > 0; i++) {
			w.waiting.shift()?.();
			await settle();
		}
		expect(w.most, "data.json writes in flight at once").toBe(1);
		expect(p.disk.boardOwners, "data.json once every write landed").toEqual({ "k.board": "Ideas.canvas" });
	});

	it("a hide's two events, visibilitychange then pagehide, each flushing: one write, and the second hide sends nothing", async () => {
		const p = await device();
		const w = slowWrites(p);
		const before = p.writes;
		p.settings.penReticle = !p.settings.penReticle;
		p.settingsDirty = true;
		void p.flushSettings(true);
		void p.flushSettings(true);
		await settle();
		expect(w.most, "data.json writes in flight at once").toBe(1);
		w.waiting.shift()?.();
		await settle();
		expect(p.writes - before, "writes at the hide's two events").toBe(1);
		expect(p.disk.penReticle).toBe(p.settings.penReticle);
	});

	it("a save whose read took the file before the hide's write and lands after that write landed: it reads again, and data.json and memory keep the owners row", async () => {
		const p = await device();
		const w = slowWrites(p);
		const reads: Array<() => void> = [];
		p.loadData = () => {
			const then = JSON.parse(JSON.stringify(p.disk));
			return new Promise((resolve) => reads.push(() => resolve(then)));
		};
		p.settings.boardOwners["k.board"] = "Ideas.canvas";
		p.saveSettingsNow();
		void p.flushSettings(true);
		expect(w.inFlight, "premise: the hide's write is out").toBe(1);
		w.waiting.shift()?.();
		await settle();
		expect(p.disk.boardOwners, "premise: the hide's write landed with the row").toEqual({ "k.board": "Ideas.canvas" });
		reads.shift()?.();
		await settle();
		for (let i = 0; i < 6; i++) {
			if (w.waiting.length > 0) w.waiting.shift()?.();
			else if (reads.length > 0) reads.shift()?.();
			else break;
			await settle();
		}
		expect(w.most, "data.json writes in flight at once").toBe(1);
		expect(p.settings.boardOwners, "memory once every read and write landed").toEqual({ "k.board": "Ideas.canvas" });
		expect(p.disk.boardOwners, "data.json once every read and write landed").toEqual({ "k.board": "Ideas.canvas" });
	});
});
