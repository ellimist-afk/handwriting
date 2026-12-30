import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mainSrc from "../main.ts?raw";
import onloadSrc from "../PluginOnload.ts?raw";
import settingsSrc from "../settings/PluginSettings.ts?raw";
import settingsModelSrc from "../settings/SettingsModel.ts?raw";
import settingsTabSrc from "../settings/HandwritingSettingTab.ts?raw";
import { codeOnly } from "../CodeOnly";
import {
	clearPenHardwareSeen,
	deviceHasNeverSeenAPen,
	markPenHardwareSeen,
	markPenSeen,
	nextPenToolsMode,
	normalizePenToolsMode,
	onPenToolsChanged,
	penHardwareEverSeen,
	penHardwareSeen,
	penSeenThisSession,
	penToolsListenerCountForTest,
	penToolsVisible,
	persistPenHardwareSeenToStore,
	resetPenToolsForTest,
	restorePenHardwareEverSeen,
	restorePenHardwareEverSeenFromStore,
	setPenHardwareStore,
	setPenToolsMode,
	setPersistPenHardwareSeen,
	shouldRaiseStripOnPenOff,
} from "./PenToolsMode";

describe("pen tools visibility", () => {
	beforeEach(resetPenToolsForTest);

	it("auto: mobile always, desktop only once a pen was seen", () => {
		expect(penToolsVisible("auto", true, false)).toBe(true);
		expect(penToolsVisible("auto", false, false)).toBe(false);
		expect(penToolsVisible("auto", false, true)).toBe(true);
	});

	it("show and hide override auto in both directions", () => {
		expect(penToolsVisible("show", false, false)).toBe(true);
		expect(penToolsVisible("hide", true, true)).toBe(false);
	});

	it("cycles auto -> show -> hide -> auto", () => {
		expect(nextPenToolsMode("auto")).toBe("show");
		expect(nextPenToolsMode("show")).toBe("hide");
		expect(nextPenToolsMode("hide")).toBe("auto");
	});

	it("normalizes junk to auto", () => {
		expect(normalizePenToolsMode("hide")).toBe("hide");
		expect(normalizePenToolsMode("banana")).toBe("auto");
	});

	it("pen sightings latch for the session", () => {
		expect(penSeenThisSession()).toBe(false);
		markPenSeen();
		expect(penSeenThisSession()).toBe(true);
	});
});

describe("pen tools change notifications", () => {
	beforeEach(resetPenToolsForTest);

	it("announces a mode change, and only a real one", () => {
		const heard = vi.fn();
		onPenToolsChanged(heard);
		setPenToolsMode("hide");
		expect(heard).toHaveBeenCalledTimes(1);
		setPenToolsMode("hide");
		expect(heard).toHaveBeenCalledTimes(1);
		setPenToolsMode("auto");
		expect(heard).toHaveBeenCalledTimes(2);
	});

	it("announces the first pen sighting and no later one", () => {
		const heard = vi.fn();
		onPenToolsChanged(heard);
		markPenSeen();
		expect(heard).toHaveBeenCalledTimes(1);
		markPenSeen();
		markPenSeen();
		expect(heard).toHaveBeenCalledTimes(1);
	});

	it("the unsubscribe actually unsubscribes", () => {
		const heard = vi.fn();
		const off = onPenToolsChanged(heard);
		expect(penToolsListenerCountForTest()).toBe(1);
		off();
		expect(penToolsListenerCountForTest()).toBe(0);
		setPenToolsMode("show");
		expect(heard).not.toHaveBeenCalled();
	});

	it("one listener throwing does not stop the next being told", () => {
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		const heard = vi.fn();
		onPenToolsChanged(() => {
			throw new Error("chrome failed");
		});
		onPenToolsChanged(heard);
		setPenToolsMode("hide");
		expect(heard).toHaveBeenCalledTimes(1);
		quiet.mockRestore();
	});

	it("a listener may unsubscribe from inside the announcement", () => {
		const heard = vi.fn();
		const off = onPenToolsChanged(() => off());
		onPenToolsChanged(heard);
		setPenToolsMode("hide");
		expect(heard).toHaveBeenCalledTimes(1);
		expect(penToolsListenerCountForTest()).toBe(1);
	});
});

describe("pen sightings: visibility and hardware are different questions", () => {
	beforeEach(resetPenToolsForTest);

	it("a UI sighting shows the strip without claiming a pen exists", () => {
		markPenSeen();
		expect(penSeenThisSession()).toBe(true);
		expect(penHardwareSeen()).toBe(false);
	});

	it("a real pen answers both", () => {
		markPenHardwareSeen();
		expect(penHardwareSeen()).toBe(true);
		expect(penSeenThisSession()).toBe(true);
	});

	it("a pen after a UI sighting still upgrades the hardware answer", () => {
		markPenSeen();
		markPenHardwareSeen();
		expect(penHardwareSeen()).toBe(true);
	});

	it("a mouse-only user still gets the strip on a desktop in auto mode", () => {
		markPenSeen();
		expect(penToolsVisible("auto", false, penSeenThisSession())).toBe(true);
		expect(penHardwareSeen()).toBe(false);
	});
});

describe('shouldRaiseStripOnPenOff: the pen-off half of "and hide"', () => {
	it("does not raise the strip on a device that has never seen pen hardware", () => {
		expect(shouldRaiseStripOnPenOff(false)).toBe(false);
	});

	it("still raises the strip once a real pen has been seen this session - it is the way back", () => {
		expect(shouldRaiseStripOnPenOff(true)).toBe(true);
	});
});

describe("the pen-hardware latch persists across a restart", () => {
	beforeEach(resetPenToolsForTest);
	afterEach(() => {
		vi.useRealTimers();
	});

	it("restore, then read: a device that held a pen yesterday held one today", () => {
		expect(penHardwareEverSeen()).toBe(false);
		restorePenHardwareEverSeen();
		expect(penHardwareEverSeen()).toBe(true);
	});

	it("sets the latch alone, leaving both present-tense flags false", () => {
		restorePenHardwareEverSeen();
		expect(penHardwareSeen()).toBe(false);
		expect(penSeenThisSession()).toBe(false);
	});

	it("still survives clearPenHardwareSeen after a restore, exactly as after a contact", () => {
		restorePenHardwareEverSeen();
		clearPenHardwareSeen();
		expect(penHardwareSeen()).toBe(false);
		expect(penHardwareEverSeen()).toBe(true);
	});

	it("writes the latch down on the first contact - once, and not synchronously", () => {
		vi.useFakeTimers();
		const persist = vi.fn();
		setPersistPenHardwareSeen(persist);

		markPenHardwareSeen();
		expect(persist, "a local-store write must not land inside the first ink sample").not.toHaveBeenCalled();
		expect(penHardwareEverSeen(), "the answer itself is synchronous").toBe(true);

		vi.runAllTimers();
		expect(persist).toHaveBeenCalledTimes(1);
	});

	it("a second contact schedules nothing - the edge is once, and so is the write", () => {
		vi.useFakeTimers();
		const persist = vi.fn();
		setPersistPenHardwareSeen(persist);

		markPenHardwareSeen();
		vi.runAllTimers();
		expect(persist).toHaveBeenCalledTimes(1);

		markPenHardwareSeen();
		markPenHardwareSeen();
		vi.runAllTimers();
		expect(persist).toHaveBeenCalledTimes(1);
	});

	it("a restore schedules no write at all", () => {
		vi.useFakeTimers();
		const persist = vi.fn();
		setPersistPenHardwareSeen(persist);

		restorePenHardwareEverSeen();
		vi.runAllTimers();
		expect(persist).not.toHaveBeenCalled();
	});

	it("a contact after a restore schedules no write either", () => {
		vi.useFakeTimers();
		const persist = vi.fn();
		setPersistPenHardwareSeen(persist);

		restorePenHardwareEverSeen();
		markPenHardwareSeen();
		vi.runAllTimers();
		expect(persist).not.toHaveBeenCalled();
	});
});

describe("a restore announces on the generic channel, and only on the edge", () => {
	beforeEach(resetPenToolsForTest);

	it("announces once, and the latch really is set", () => {
		const heard = vi.fn();
		onPenToolsChanged(heard);
		restorePenHardwareEverSeen();
		expect(penHardwareEverSeen(), "the latch really was set").toBe(true);
		expect(heard).toHaveBeenCalledTimes(1);
		restorePenHardwareEverSeen();
		expect(heard).toHaveBeenCalledTimes(1);
	});
});

describe("the latch is per device: it goes to the local store, not the settings file", () => {
	beforeEach(resetPenToolsForTest);
	afterEach(() => setPenHardwareStore(null));

	const KEY = "handwriting-device-pen-hardware-seen";

	const fakeStore = () => {
		const saved = new Map<string, string>();
		return {
			saved,
			load: (key: string): string | null => saved.get(key) ?? null,
			save: (key: string, value: string): void => {
				saved.set(key, value);
			},
		};
	};

	it("the first pen contact writes the device key, and nothing else", () => {
		vi.useFakeTimers();
		const store = fakeStore();
		setPenHardwareStore(store);
		setPersistPenHardwareSeen(persistPenHardwareSeenToStore);

		markPenHardwareSeen();
		vi.runAllTimers();

		expect([...store.saved.entries()]).toEqual([[KEY, "true"]]);
	});

	it("the restore reads that key back and sets the latch", () => {
		const store = fakeStore();
		store.save(KEY, "true");
		setPenHardwareStore(store);

		expect(penHardwareEverSeen(), "nothing has happened yet").toBe(false);
		restorePenHardwareEverSeenFromStore();
		expect(penHardwareEverSeen(), "this device has held a pen before").toBe(true);
	});

	it("a device with no key of its own restores nothing, whatever data.json says", () => {
		const store = fakeStore();
		setPenHardwareStore(store);

		restorePenHardwareEverSeenFromStore();

		expect(penHardwareEverSeen(), "a synced setting must not latch this device").toBe(false);
	});

	it("a key holding anything but true is not a pen", () => {
		const store = fakeStore();
		store.save(KEY, "false");
		setPenHardwareStore(store);

		restorePenHardwareEverSeenFromStore();

		expect(penHardwareEverSeen()).toBe(false);
	});

	it("no store registered is a no-op on both halves, not a crash", () => {
		setPenHardwareStore(null);

		expect(() => persistPenHardwareSeenToStore()).not.toThrow();
		expect(() => restorePenHardwareEverSeenFromStore()).not.toThrow();
		expect(penHardwareEverSeen()).toBe(false);
	});

	it("a store that throws costs the session its write, not the ink", () => {
		setPenHardwareStore({
			load: () => {
				throw new Error("storage denied");
			},
			save: () => {
				throw new Error("storage denied");
			},
		});

		expect(() => persistPenHardwareSeenToStore()).not.toThrow();
		expect(() => restorePenHardwareEverSeenFromStore()).not.toThrow();
		expect(penHardwareEverSeen(), "a denied read is not a pen").toBe(false);
	});
});

describe("the restore accepts either spelling of a stored true", () => {
	beforeEach(resetPenToolsForTest);
	afterEach(() => setPenHardwareStore(null));

	const storeReturning = (value: unknown): void => {
		setPenHardwareStore({
			load: () => value as string | boolean | null,
			save: () => {},
		});
	};

	it.each([
		["the string this module writes", "true"],
		["a JSON-decoded boolean", true],
	])("restores the latch from %s", (_label, value) => {
		storeReturning(value);

		expect(penHardwareEverSeen(), "nothing has happened yet").toBe(false);
		restorePenHardwareEverSeenFromStore();
		expect(penHardwareEverSeen()).toBe(true);
	});

	it.each([
		["the string false", "false"],
		["a decoded boolean false", false],
		["an empty store", null],
		["a store that answers undefined", undefined],
		["a truthy number", 1],
		["the wrong case", "TRUE"],
		["an object", {}],
		["garbage", "yes please"],
	])("leaves the latch alone for %s", (_label, value) => {
		storeReturning(value);

		restorePenHardwareEverSeenFromStore();

		expect(penHardwareEverSeen(), "a mouse-only device must not be latched").toBe(false);
	});

	it("still writes the string, even on a device whose store decodes booleans", () => {
		vi.useFakeTimers();
		const saved = new Map<string, string>();
		setPenHardwareStore({
			load: () => true,
			save: (key: string, value: string) => {
				saved.set(key, value);
			},
		});
		setPersistPenHardwareSeen(persistPenHardwareSeenToStore);

		markPenHardwareSeen();
		vi.runAllTimers();

		expect([...saved.values()], "the widened read must not widen the write").toEqual(["true"]);
	});
});

describe("main.ts restores the latch before any strip can be built", () => {
	const src = codeOnly(mainSrc).replace(/\r\n/g, "\n");
	const settingsCode = codeOnly(settingsSrc).replace(/\r\n/g, "\n");
	const onloadCode = codeOnly(onloadSrc).replace(/\r\n/g, "\n");
	const allCode = [src, onloadCode, settingsCode, codeOnly(settingsModelSrc).replace(/\r\n/g, "\n")].join("\n");
	const tabCode = codeOnly(settingsTabSrc).replace(/\r\n/g, "\n");

	const LOAD = "await this.loadSettings();";
	const LOAD_SETTINGS = "async function loadSettings(this: HandwritingPlugin): Promise<void> {";
	const STRIP_HOST = "this.registerEditorExtension(inkOverlayExtension());";
	const STORE = "setPenHardwareStore({";
	const MODE = "setPenToolsMode(this.settings.penTools);";
	const RESTORE = "restorePenHardwareEverSeenFromStore();";

	const onlyIndexOf = (needle: string, what: string, text = src, file = "main.ts"): number => {
		const at = text.indexOf(needle);
		expect(at, `${what} is not in ${file} any more: ${needle}`).toBeGreaterThan(-1);
		expect(text.indexOf(needle, at + 1), `${what} is no longer unique in ${file}`).toBe(-1);
		return at;
	};

	it("awaits loadSettings before it registers the editor extension that builds strips", () => {
		const load = onlyIndexOf(LOAD, "the settings load");
		const views = onlyIndexOf("this.onloadViews();", "the views phase call");
		const phase = onlyIndexOf("function onloadViews(this: HandwritingPlugin): void {", "the views phase", onloadCode, "PluginOnload.ts");
		const after = onlyIndexOf("function onloadNoteChrome(this: HandwritingPlugin): void {", "the phase after views", onloadCode, "PluginOnload.ts");
		const host = onlyIndexOf(STRIP_HOST, "the note surface's strip host", onloadCode, "PluginOnload.ts");
		expect(load, "settings must be read before any surface exists").toBeLessThan(views);
		expect(host, "the strip host is registered in the views phase").toBeGreaterThan(phase);
		expect(host, "the strip host is registered in the views phase").toBeLessThan(after);
	});

	it("wires the device store before loadSettings is ever called, and before the restore reads through the seam", () => {
		const device = onlyIndexOf("await this.onloadDevice();", "the device phase call");
		const phase = onlyIndexOf("async function onloadDevice(this: HandwritingPlugin): Promise<void> {", "the device phase", onloadCode, "PluginOnload.ts");
		const after = onlyIndexOf("function onloadStore(this: HandwritingPlugin): void {", "the phase after device", onloadCode, "PluginOnload.ts");
		const store = onlyIndexOf(STORE, "the pen hardware device store wiring", onloadCode, "PluginOnload.ts");
		const load = onlyIndexOf(LOAD, "the settings load");
		onlyIndexOf(RESTORE, "the latch restore", settingsCode, "PluginSettings.ts");

		expect(store, "the store is wired in the device phase").toBeGreaterThan(phase);
		expect(store, "the store is wired in the device phase").toBeLessThan(after);
		expect(device, "the store must be registered before settings load").toBeLessThan(load);
	});

	const bodyOfMethod = (signature: string): string => {
		const at = onlyIndexOf(signature, "the settings reader's declaration", settingsCode, "PluginSettings.ts");
		const open = settingsCode.indexOf("{", at);
		expect(open, "that declaration has no body at all").toBeGreaterThan(-1);
		let depth = 0;
		for (let i = open; i < settingsCode.length; i += 1) {
			if (settingsCode[i] === "{") depth += 1;
			else if (settingsCode[i] === "}") {
				depth -= 1;
				if (depth === 0) return settingsCode.slice(open + 1, i);
			}
		}
		throw new Error(`${signature} never closes: the brace walk ran off the end of PluginSettings.ts`);
	};

	it("restores the latch INSIDE loadSettings, and before the pen tools mode is applied", () => {
		const body = bodyOfMethod(LOAD_SETTINGS);

		expect(body.length, "the brace walk collapsed to something far smaller than this method").toBeGreaterThan(4000);
		expect(body, "the brace walk ran past loadSettings into settingsFrom").not.toContain(
			"function settingsFrom(this: HandwritingPlugin, raw: Partial<HandwritingSettings> | null | undefined): HandwritingSettings {"
		);

		const restore = body.indexOf(RESTORE);
		const apply = body.indexOf("this.applyRuntimeSettings();");
		expect(
			restore,
			"the restore has left loadSettings: a latch restored after the first strip is built leaves a pen device with no Keyboard button"
		).toBeGreaterThan(-1);
		expect(apply, "loadSettings no longer applies the runtime settings").toBeGreaterThan(-1);
		expect(bodyOfMethod("function applyRuntimeSettings(this: HandwritingPlugin): void {"), "the pen tools mode is no longer applied").toContain(MODE);
		expect(restore, "the latch must be set before the mode that decides who gets a strip").toBeLessThan(apply);
	});

	it("reads the latch from no setting at all, so a synced data.json cannot carry it", () => {
		expect(allCode, "the setting is read again; the latch would travel between machines").not.toContain(
			"settings.penHardwareEverSeen"
		);
		expect(tabCode, "the settings page reads the setting again; the latch would travel between machines").not.toContain(
			"settings.penHardwareEverSeen"
		);
		expect(allCode, "the normalise is back; an old key from another machine would be trusted").not.toContain(
			"raw?.penHardwareEverSeen"
		);
		expect(tabCode, "the settings page normalises the old key; an old key from another machine would be trusted").not.toContain(
			"raw?.penHardwareEverSeen"
		);
	});

	it("never calls markPenHardwareSeen", () => {
		expect(allCode).not.toContain("markPenHardwareSeen(");
		expect(tabCode, "the settings page replays a stored fact as a contact").not.toContain("markPenHardwareSeen(");
	});
});

describe("deviceHasNeverSeenAPen: the pen-less test", () => {
	beforeEach(resetPenToolsForTest);

	it("true after a reset - a device whose store has never recorded a pen", () => {
		expect(deviceHasNeverSeenAPen()).toBe(true);
	});

	it("false once a real pen has touched or hovered the glass this session", () => {
		markPenHardwareSeen();
		expect(deviceHasNeverSeenAPen()).toBe(false);
	});

	it("CLOSED: stays false after a mouse-ink-off, for a device that has held a pen this session", () => {
		markPenHardwareSeen();
		expect(deviceHasNeverSeenAPen()).toBe(false);
		clearPenHardwareSeen();
		expect(deviceHasNeverSeenAPen()).toBe(false);
	});
});
