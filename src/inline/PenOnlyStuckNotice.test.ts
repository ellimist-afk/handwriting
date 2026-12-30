import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
	class El {
		private cls = new Set<string>();
		readonly classList = {
			contains: (c: string): boolean => this.cls.has(c),
			add: (c: string): void => void this.cls.add(c),
			remove: (c: string): void => void this.cls.delete(c),
		};
		parentElement: El | null = null;
		children: El[] = [];
		text = "";
		private attrs = new Map<string, string>();
		private handlers = new Map<string, Array<(ev: unknown) => void>>();
		scrollTop = 0;
		box = { left: 0, right: 800 };
		style: Record<string, string> = {};
		constructor(cls = "", attrs: Record<string, string> = {}, readonly tag = "div") {
			for (const c of cls.split(" ").filter(Boolean)) this.cls.add(c);
			for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
		}
		getAttribute(n: string): string | null {
			return this.attrs.get(n) ?? null;
		}
		setAttribute(n: string, v: string): void {
			this.attrs.set(n, v);
		}
		div(cls = "", attrs: Record<string, string> = {}): El {
			return this.add(new El(cls, attrs));
		}
		createDiv(o: { cls?: string } = {}): El {
			return this.div(o.cls ?? "");
		}
		createEl(tag: string, o: { text?: string; cls?: string } = {}): El {
			const child = this.add(new El(o.cls ?? "", {}, tag));
			child.text = o.text ?? "";
			return child;
		}
		private add(child: El): El {
			child.parentElement = this;
			this.children.push(child);
			return child;
		}
		append(child: El): void {
			child.remove();
			this.add(child);
		}
		setCssStyles(s: Record<string, string>): void {
			Object.assign(this.style, s);
		}
		remove(): void {
			const p = this.parentElement;
			if (p) p.children = p.children.filter((c) => c !== this);
			this.parentElement = null;
		}
		contains(n: unknown): boolean {
			for (let e = n as El | null; e; e = e.parentElement) if (e === this) return true;
			return false;
		}
		getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; width: number; height: number } {
			return { left: this.box.left, right: this.box.right, top: 0, bottom: 600, width: this.box.right - this.box.left, height: 600 };
		}
		addEventListener(type: string, fn: (ev: unknown) => void): void {
			this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
		}
		removeEventListener(type: string, fn: (ev: unknown) => void): void {
			this.handlers.set(type, (this.handlers.get(type) ?? []).filter((h) => h !== fn));
		}
		click(): void {
			const path: El[] = [this];
			for (let e = this.parentElement; e; e = e.parentElement) path.push(e);
			for (const e of path) for (const h of [...(e.handlers.get("click") ?? [])]) h({ type: "click", target: this });
		}
		all(): El[] {
			return [this, ...this.children.flatMap((c) => c.all())];
		}
	}
	const where: { parent: El | null } = { parent: null };
	class FakeNotice {
		readonly containerEl = new El("notice");
		readonly messageEl: El;
		hidden = false;
		constructor(
			readonly message: unknown,
			readonly duration?: number
		) {
			this.messageEl = this.containerEl.div("notice-message");
			this.messageEl.text = String(message);
			this.containerEl.addEventListener("click", () => this.hide());
			where.parent?.append(this.containerEl);
			notices.push(this);
		}
		hide(): void {
			this.hidden = true;
			this.containerEl.remove();
		}
	}
	const notices: FakeNotice[] = [];
	return { El, FakeNotice, notices, where };
});

vi.mock("obsidian", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Notice: fake.FakeNotice }));

import { PEN_ONLY_KEY, mountPenOnlyGate, mountPenOnlyReading, penOnlyEnabled, resetPenOnlyForTest, setPenOnly, setPenOnlyStore, unmountAllPenOnlyGates } from "./PenOnlyTouch";

type El = InstanceType<typeof fake.El>;
type Notice = InstanceType<typeof fake.FakeNotice>;

const WORDS = "Pen only mode is on. Touch is blocked.";
const BUTTON = "Turn off";

interface Listener {
	type: string;
	fn: (ev: Event) => void;
	capture: boolean;
}

class Win {
	readonly root = new fake.El("app-container");
	readonly document = { getElementsByClassName: (c: string): El[] => this.root.all().filter((e) => e.classList.contains(c)) };
	closed = false;
	listeners: Listener[] = [];
	addEventListener(type: string, fn: (ev: Event) => void, opts?: boolean | { capture?: boolean }): void {
		this.listeners.push({ type, fn, capture: typeof opts === "boolean" ? opts : opts?.capture === true });
	}
	removeEventListener(type: string, fn: (ev: Event) => void, opts?: boolean | { capture?: boolean }): void {
		const capture = typeof opts === "boolean" ? opts : opts?.capture === true;
		this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
	}
}

interface FakeEvent {
	type: string;
	target: unknown;
	defaultPrevented: boolean;
	stopped: boolean;
	preventDefault(): void;
	stopPropagation(): void;
	[k: string]: unknown;
}

function fakeEvent(type: string, target: unknown, fields: Record<string, unknown>): FakeEvent {
	return {
		type,
		target,
		defaultPrevented: false,
		stopped: false,
		preventDefault() {
			this.defaultPrevented = true;
		},
		stopPropagation() {
			this.stopped = true;
		},
		...fields,
	};
}

function send(win: Win, ev: FakeEvent): boolean {
	for (const l of win.listeners.filter((x) => x.type === ev.type && x.capture)) l.fn(ev as unknown as Event);
	expect(ev.defaultPrevented, `premise: ${ev.type} prevented without being stopped, or the reverse`).toBe(ev.stopped);
	return ev.defaultPrevented;
}

type Size = { rx: number; ry: number };
const FINGER: Size = { rx: 31.5, ry: 32 };
const PALM: Size = { rx: 21.5, ry: 42 };

let nextId = 1;

function contact(win: Win, target: El, size: Size) {
	const id = nextId++;
	const at = (type: string, x: number, y: number, primary: boolean): boolean =>
		send(win, fakeEvent(type, target, { pointerType: "touch", pointerId: id, isPrimary: primary, clientX: x, clientY: y, width: size.rx * 2, height: size.ry * 2 }));
	const t = (x: number, y: number) => ({ identifier: 100 + id, clientX: x, clientY: y, target, radiusX: size.rx, radiusY: size.ry });
	return { id, at, t };
}

function finger(win: Win, target: El, o: { x?: number; y?: number; dy?: number; ms?: number; moves?: number; size?: Size } = {}): boolean[] {
	const { x = 400, y = 300, dy = 0, ms = 80, moves = 0, size = FINGER } = o;
	const c = contact(win, target, size);
	const out = [c.at("pointerdown", x, y, true), send(win, fakeEvent("touchstart", target, { changedTouches: [c.t(x, y)], touches: [c.t(x, y)] }))];
	const step = ms / (moves + 1);
	for (let i = 1; i <= moves; i++) {
		vi.advanceTimersByTime(step);
		const yy = y + (dy * i) / moves;
		out.push(c.at("pointermove", x, yy, true), send(win, fakeEvent("touchmove", target, { changedTouches: [c.t(x, yy)], touches: [c.t(x, yy)] })));
	}
	vi.advanceTimersByTime(step);
	out.push(c.at("pointerup", x, y + dy, true), send(win, fakeEvent("touchend", target, { changedTouches: [c.t(x, y + dy)], touches: [] })));
	return out;
}

const tap = (win: Win, target: El, size: Size = FINGER): boolean[] => finger(win, target, { size });
const swipe = (win: Win, target: El): boolean[] => finger(win, target, { dy: -300, ms: 200, moves: 10 });
const hold = (win: Win, target: El): boolean[] => finger(win, target, { ms: 1000, moves: 4, dy: 6 });

function pen(win: Win, target: El, hover = false): void {
	const id = 900 + nextId++;
	const p = (type: string, y: number, buttons: number) => send(win, fakeEvent(type, target, { pointerType: "pen", pointerId: id, isPrimary: true, clientX: 400, clientY: y, buttons, width: 1, height: 1 }));
	if (hover) {
		p("pointermove", 300, 0);
		return;
	}
	p("pointerdown", 300, 1);
	for (let i = 1; i <= 3; i++) {
		vi.advanceTimersByTime(8);
		p("pointermove", 300 + i * 4, 1);
	}
	p("pointerup", 312, 0);
}

function taps(win: Win, target: El, n: number, gapMs = 500, size: Size = FINGER): boolean[][] {
	const out: boolean[][] = [];
	for (let i = 0; i < n; i++) {
		if (i > 0) vi.advanceTimersByTime(gapMs);
		out.push(tap(win, target, size));
	}
	return out;
}

function editNote(win: Win) {
	const leaf = win.root.div("workspace-leaf-content", { "data-type": "markdown" });
	const header = leaf.div("view-header");
	const source = leaf.div("view-content").div("markdown-source-view");
	const scroller = source.div("cm-scroller");
	const line = scroller.div("cm-content").div("cm-line");
	const ink = scroller.div("handwriting-ink-overlay");
	return { owner: {}, header, scroller, line, ink };
}

function mountEdit(win: Win, n: ReturnType<typeof editNote>, penOff: () => boolean = () => false): void {
	mountPenOnlyGate(n.owner, n.scroller as unknown as HTMLElement, win as unknown as Window, penOff);
}

function readNote(win: Win) {
	const leaf = win.root.div("workspace-leaf-content", { "data-type": "markdown" });
	const header = leaf.div("view-header");
	const reading = leaf.div("view-content").div("markdown-reading-view");
	const para = reading.div("markdown-preview-view markdown-rendered").div("el-p");
	return { header, reading, para };
}

function mountRead(win: Win, penOff: () => boolean = () => false): void {
	mountPenOnlyReading(win as unknown as Window, penOff);
}

function theNotice(): Notice {
	expect(fake.notices.length, "claim: not exactly one notice").toBe(1);
	return fake.notices[0]!;
}

const buttonsOf = (n: Notice): El[] => n.containerEl.all().filter((e) => e.tag === "button");

function buttonOf(n: Notice): El {
	const b = buttonsOf(n);
	expect(b.length, "claim: the notice has not exactly one button").toBe(1);
	return b[0]!;
}

const allEaten = (steps: boolean[][]): boolean => steps.every((s) => s.every(Boolean));
const noneEaten = (steps: boolean[][]): boolean => steps.every((s) => s.every((x) => !x));

function turnOn(): void {
	setPenOnly(true);
	vi.advanceTimersByTime(5100);
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
	vi.advanceTimersByTime(60_000);
	unmountAllPenOnlyGates();
	resetPenOnlyForTest();
	fake.notices.length = 0;
	fake.where.parent = null;
});

afterEach(() => {
	unmountAllPenOnlyGates();
	resetPenOnlyForTest();
	fake.notices.length = 0;
	fake.where.parent = null;
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("pen only: the stuck notice shows", () => {
	it("F1 pen only on, no pen: three finger taps on the note within 5 s show one notice, with the words and one button", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 2);
		expect(fake.notices.length, "claim: a notice before the third try").toBe(0);
		vi.advanceTimersByTime(500);
		tap(win, n.line);
		const notice = theNotice();
		expect(notice.message, "claim: not the agreed words").toBe(WORDS);
		expect(buttonOf(notice).text, "claim: not the agreed button").toBe(BUTTON);
		expect(notice.hidden, "claim: the notice closed at once").toBe(false);
	});

	it("F2 the same with three swipes", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		for (let i = 0; i < 3; i++) {
			if (i > 0) vi.advanceTimersByTime(500);
			swipe(win, n.line);
		}
		expect(theNotice().message).toBe(WORDS);
	});

	it("F3 the same in reading view", () => {
		const win = new Win();
		const n = readNote(win);
		turnOn();
		mountRead(win);
		taps(win, n.para, 3);
		const notice = theNotice();
		expect(notice.message).toBe(WORDS);
		expect(buttonOf(notice).text).toBe(BUTTON);
	});

	it("F4 the button: pen only is off and saved off, the notice is gone, and the next finger reaches the note", () => {
		const saved: Array<[string, string]> = [];
		setPenOnlyStore({ load: () => "true", save: (k, v) => void saved.push([k, v]) });
		expect(penOnlyEnabled(), "premise: pen only not on from the store").toBe(true);
		const win = new Win();
		const n = editNote(win);
		mountEdit(win, n);
		taps(win, n.line, 3);
		const notice = theNotice();
		buttonOf(notice).click();
		expect(penOnlyEnabled(), "claim: pen only still on after the button").toBe(false);
		expect(saved.at(-1), "claim: the off was not saved on this device").toEqual([PEN_ONLY_KEY, "false"]);
		expect(notice.hidden, "claim: the notice stayed up").toBe(true);
		expect(noneEaten([tap(win, n.line), swipe(win, n.line)]), "claim: a finger after the button was still kept from the note").toBe(true);
	});

	it("F5 a finger tap on the button, on both streams, reaches it and turns pen only off, in a note and in reading view", () => {
		for (const view of ["note", "reading"] as const) {
			unmountAllPenOnlyGates();
			resetPenOnlyForTest();
			fake.notices.length = 0;
			const win = new Win();
			fake.where.parent = win.root.div("notice-container");
			turnOn();
			let target: El;
			if (view === "note") {
				const n = editNote(win);
				mountEdit(win, n);
				target = n.line;
			} else {
				target = readNote(win).para;
				mountRead(win);
			}
			taps(win, target, 3);
			const notice = theNotice();
			const button = buttonOf(notice);
			expect(noneEaten([tap(win, button)]), `claim (${view}): a gate ate a finger on the button`).toBe(true);
			button.click();
			expect(penOnlyEnabled(), `claim (${view}): the tap on the button left pen only on`).toBe(false);
			expect(notice.hidden, `claim (${view}): the notice stayed up`).toBe(true);
		}
	});
});

describe("pen only: the stuck notice does not show", () => {
	it("N1 a pen on or over the note within 5 s before the first try, or between the first and the third", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		pen(win, n.ink);
		vi.advanceTimersByTime(4000);
		taps(win, n.line, 3);
		expect(fake.notices.length, "claim: shown with a pen stroke 4 s before the first try").toBe(0);

		vi.advanceTimersByTime(10_000);
		pen(win, n.ink, true);
		vi.advanceTimersByTime(4500);
		taps(win, n.line, 3, 200);
		expect(fake.notices.length, "claim: shown with a pen hover 4.5 s before the first try").toBe(0);

		vi.advanceTimersByTime(10_000);
		tap(win, n.line);
		vi.advanceTimersByTime(300);
		pen(win, n.ink);
		vi.advanceTimersByTime(300);
		taps(win, n.line, 2, 300);
		expect(fake.notices.length, "claim: shown with a pen stroke between the first try and the third").toBe(0);

		vi.advanceTimersByTime(10_000);
		const r = readNote(win);
		mountRead(win);
		pen(win, r.para, true);
		vi.advanceTimersByTime(3000);
		taps(win, r.para, 3);
		expect(fake.notices.length, "claim: shown in reading view with a pen hover 3 s before the first try").toBe(0);
	});

	it("CONTROL N1: the last pen 5.1 s before the first try: the notice shows", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		pen(win, n.ink);
		vi.advanceTimersByTime(5100);
		taps(win, n.line, 3);
		expect(theNotice().message).toBe(WORDS);
	});

	it("N2 one contact held a second or more, with small moves, is a resting hand and not a try", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		for (let i = 0; i < 3; i++) {
			if (i > 0) vi.advanceTimersByTime(300);
			hold(win, n.line);
		}
		expect(fake.notices.length, "claim: three held contacts showed it").toBe(0);

		vi.advanceTimersByTime(10_000);
		tap(win, n.line);
		vi.advanceTimersByTime(300);
		hold(win, n.line);
		vi.advanceTimersByTime(300);
		tap(win, n.line);
		expect(fake.notices.length, "claim: two taps and a held contact showed it").toBe(0);
	});

	it("N3 contacts of palm size, where the size can be trusted, are not tries; a contact that grows to palm size is not one either", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 3, 500, PALM);
		expect(fake.notices.length, "claim: three palm-sized taps showed it").toBe(0);

		vi.advanceTimersByTime(10_000);
		for (let i = 0; i < 3; i++) {
			if (i > 0) vi.advanceTimersByTime(300);
			const c = contact(win, n.line, FINGER);
			c.at("pointerdown", 400, 300, true);
			vi.advanceTimersByTime(40);
			send(win, fakeEvent("pointermove", n.line, { pointerType: "touch", pointerId: c.id, isPrimary: true, clientX: 400, clientY: 302, width: 90, height: 90 }));
			vi.advanceTimersByTime(40);
			c.at("pointerup", 400, 302, true);
		}
		expect(fake.notices.length, "claim: three contacts that grew to palm size showed it").toBe(0);
	});

	it("CONTROL N3: a 39.5 px contact is a finger; where sizes cannot be trusted (Android), palm-sized taps count", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 3, 500, { rx: 39.5, ry: 39.5 });
		expect(fake.notices.length, "claim: three 39.5 px taps did not show it").toBe(1);

		unmountAllPenOnlyGates();
		resetPenOnlyForTest();
		fake.notices.length = 0;
		vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 13) obsidian/1.12.3", platform: "Linux armv8l", maxTouchPoints: 10 });
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 3, 500, PALM);
		expect(fake.notices.length, "claim: on Android, where sizes say nothing, three taps did not show it").toBe(1);
	});

	it("N4 a writing hand: his palm report's rows, a finger and a palm 0.3 ms apart, 343 px closing to 141 px, between pen strokes", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		for (let line = 0; line < 4; line++) {
			pen(win, n.ink);
			vi.advanceTimersByTime(464);
			const f = contact(win, n.line, FINGER);
			const p = contact(win, n.line, PALM);
			f.at("pointerdown", 396, 362.5, true);
			send(win, fakeEvent("touchstart", n.line, { changedTouches: [f.t(396, 362.5)], touches: [f.t(396, 362.5)] }));
			vi.advanceTimersByTime(0.3);
			p.at("pointerdown", 375.5, 705, false);
			send(win, fakeEvent("touchstart", n.line, { changedTouches: [p.t(375.5, 705)], touches: [f.t(396, 362.5), p.t(375.5, 705)] }));
			for (let i = 1; i <= 10; i++) {
				vi.advanceTimersByTime(8);
				const fx = 396 + (22 * i) / 10;
				const fy = 362.5 + (100.5 * i) / 10;
				const px = 375.5 + (42.5 * i) / 10;
				const py = 705 - (101 * i) / 10;
				f.at("pointermove", fx, fy, true);
				p.at("pointermove", px, py, false);
				send(win, fakeEvent("touchmove", n.line, { changedTouches: [f.t(fx, fy), p.t(px, py)], touches: [f.t(fx, fy), p.t(px, py)] }));
			}
			expect(Math.round(Math.hypot(418 - 418, 604 - 463)), "premise: the pair does not close to 141 px").toBe(141);
			f.at("pointerup", 418, 463, true);
			send(win, fakeEvent("touchend", n.line, { changedTouches: [f.t(418, 463)], touches: [p.t(418, 604)] }));
			p.at("pointerup", 418, 604, false);
			send(win, fakeEvent("touchend", n.line, { changedTouches: [p.t(418, 604)], touches: [] }));
			vi.advanceTimersByTime(200);
			pen(win, n.ink);
			vi.advanceTimersByTime(300);
		}
		expect(fake.notices.length, "claim: a writing hand showed it").toBe(0);
	});

	it("N5 Keyboard mode on, pen only off, or a touch outside the note: no notice", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n, () => true);
		taps(win, n.line, 3);
		expect(fake.notices.length, "claim: shown in Keyboard mode").toBe(0);

		unmountAllPenOnlyGates();
		mountEdit(win, n);
		setPenOnly(false);
		vi.advanceTimersByTime(10_000);
		taps(win, n.line, 3);
		expect(fake.notices.length, "claim: shown with pen only off").toBe(0);

		setPenOnly(true);
		vi.advanceTimersByTime(10_000);
		taps(win, n.header, 3);
		const r = readNote(win);
		mountRead(win);
		vi.advanceTimersByTime(10_000);
		taps(win, r.header, 3);
		expect(fake.notices.length, "claim: shown for touches outside the note").toBe(0);
	});

	it("N6 a notice up: no second", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 3);
		const first = theNotice();
		vi.advanceTimersByTime(500);
		taps(win, n.line, 6, 300);
		expect(fake.notices.length, "claim: a second notice while one is up").toBe(1);
		expect(first.hidden, "claim: the tries closed it").toBe(false);
	});

	it("N7 two tries, a 6 s gap, one more: no notice; two more within the 5 s then show it", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 2);
		vi.advanceTimersByTime(6000);
		tap(win, n.line);
		expect(fake.notices.length, "claim: shown across a 6 s gap").toBe(0);
		vi.advanceTimersByTime(500);
		taps(win, n.line, 2);
		expect(fake.notices.length, "claim: three tries inside 5 s after the gap did not show it").toBe(1);
	});

	it("N8 a pen stroke on the note with pen only off, pen only turned on 1 s later, three taps from 2 s after the stroke: no notice", () => {
		const win = new Win();
		const n = editNote(win);
		mountEdit(win, n);
		pen(win, n.ink);
		expect(win.listeners.length, "premise: a gate listened with pen only off").toBe(0);
		vi.advanceTimersByTime(1000);
		setPenOnly(true);
		vi.advanceTimersByTime(1000);
		taps(win, n.line, 3);
		expect(fake.notices.length, "claim: shown with a pen stroke 2 s before the first try, made with pen only off").toBe(0);
	});

	it("CONTROL N8: three taps from 5.1 s after pen only was turned on: the notice shows", () => {
		const win = new Win();
		const n = editNote(win);
		mountEdit(win, n);
		setPenOnly(true);
		vi.advanceTimersByTime(5100);
		taps(win, n.line, 3);
		expect(fake.notices.length, "claim: three taps from 5.1 s after the switch did not show it").toBe(1);
	});

	it("CONTROL N8: pen only loaded as on at startup, three taps at once: the notice shows", () => {
		setPenOnlyStore({ load: () => "true", save: () => undefined });
		expect(penOnlyEnabled(), "premise: pen only not on from the store").toBe(true);
		const win = new Win();
		const n = editNote(win);
		mountEdit(win, n);
		taps(win, n.line, 3);
		expect(fake.notices.length, "claim: three taps right after startup with pen only loaded on did not show it").toBe(1);
	});
});

describe("pen only: the stuck notice shows once for each time pen only is turned on, and once after a start with it on", () => {
	const CLOSERS: [name: string, close: (win: Win, ink: El, notice: Notice) => void][] = [
		["a pen stroke", (win, ink) => pen(win, ink)],
		["a pen hover", (win, ink) => pen(win, ink, true)],
		["its 10 s", () => void vi.advanceTimersByTime(10_000)],
		["a tap on it", (_win, _ink, notice) => notice.containerEl.click()],
	];
	const later = (win: Win, target: El): void => {
		for (const ms of [6000, 40_000, 600_000]) {
			vi.advanceTimersByTime(ms);
			taps(win, target, 3);
		}
	};

	it.each(CLOSERS)("O1 closed by %s: none again while pen only stays on; turned off and on again, once more", (name, close) => {
		const win = new Win();
		const n = editNote(win);
		mountEdit(win, n);
		for (const turn of [1, 2]) {
			setPenOnly(false);
			turnOn();
			taps(win, n.line, 3);
			expect(fake.notices.length, `claim: turned on ${turn} times, not shown ${turn} times`).toBe(turn);
			const notice = fake.notices[turn - 1]!;
			close(win, n.ink, notice);
			expect(notice.hidden, `premise: ${name} did not close it`).toBe(true);
			later(win, n.line);
			expect(fake.notices.length, `claim: shown again after ${name} closed it, with pen only never turned off`).toBe(turn);
		}
	});

	it.each(CLOSERS)("O2 a start with pen only on, closed by %s: once in all", (name, close) => {
		setPenOnlyStore({ load: () => "true", save: () => undefined });
		const win = new Win();
		const n = editNote(win);
		mountEdit(win, n);
		taps(win, n.line, 3);
		const notice = theNotice();
		close(win, n.ink, notice);
		expect(notice.hidden, `premise: ${name} did not close it`).toBe(true);
		later(win, n.line);
		expect(fake.notices.length, `claim: shown again after ${name} closed it`).toBe(1);
	});

	it("O3 two windows, a reading view and a board: once in all, not once each", () => {
		const [here, there] = [new Win(), new Win()];
		const n = editNote(here);
		const other = editNote(there);
		const r = readNote(there);
		const board = there.root.div("workspace-leaf-content", { "data-type": "canvas" }).div("canvas-wrapper");
		turnOn();
		mountEdit(here, n);
		mountEdit(there, other);
		mountRead(there);
		mountPenOnlyGate({}, board as unknown as HTMLElement, there as unknown as Window, () => false, undefined, undefined, undefined, { held: () => false, act: () => false });
		taps(here, n.line, 3);
		const notice = theNotice();
		pen(here, n.ink);
		expect(notice.hidden, "premise: the pen did not close it").toBe(true);
		for (const target of [other.line, r.para, board]) {
			vi.advanceTimersByTime(40_000);
			expect(allEaten(taps(there, target, 3)), "premise: a finger passed").toBe(true);
		}
		expect(fake.notices.length, "claim: shown once more somewhere else").toBe(1);
	});

	it("O4 pen only set on while it is on is no new turn", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 3);
		pen(win, n.ink);
		turnOn();
		later(win, n.line);
		expect(fake.notices.length, "claim: shown again though pen only was never turned off").toBe(1);
	});
});

describe("pen only: the stuck notice goes away", () => {
	it("G1 a pen on or over the note closes it, in a note and in reading view", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 3);
		const first = theNotice();
		pen(win, n.ink);
		expect(first.hidden, "claim: a pen stroke on the note left it up").toBe(true);

		setPenOnly(false);
		turnOn();
		taps(win, n.line, 3);
		expect(fake.notices.length, "premise: not shown again").toBe(2);
		pen(win, n.line, true);
		expect(fake.notices[1]!.hidden, "claim: a pen hover over the note left it up").toBe(true);

		const r = readNote(win);
		mountRead(win);
		setPenOnly(false);
		turnOn();
		taps(win, r.para, 3);
		expect(fake.notices.length, "premise: not shown in reading view").toBe(3);
		pen(win, r.para, true);
		expect(fake.notices[2]!.hidden, "claim: a pen hover over the reading view left it up").toBe(true);
	});

	it("G2 10 s close it", () => {
		const win = new Win();
		const n = editNote(win);
		turnOn();
		mountEdit(win, n);
		taps(win, n.line, 3);
		const notice = theNotice();
		vi.advanceTimersByTime(9900);
		expect(notice.hidden, "claim: closed before 10 s").toBe(false);
		vi.advanceTimersByTime(100);
		expect(notice.hidden, "claim: still up at 10 s").toBe(true);
	});
});

describe("pen only: touch is eaten as before", () => {
	it("CONTROL every finger event the gates take is still eaten, with the notice never shown, up, and closed", () => {
		for (const view of ["note", "reading"] as const) {
			unmountAllPenOnlyGates();
			resetPenOnlyForTest();
			fake.notices.length = 0;
			const win = new Win();
			turnOn();
			let target: El;
			if (view === "note") {
				const n = editNote(win);
				mountEdit(win, n);
				target = n.line;
			} else {
				target = readNote(win).para;
				mountRead(win);
			}
			expect(allEaten(taps(win, target, 2)), `claim (${view}): a finger passed before the notice`).toBe(true);
			expect(allEaten([tap(win, target)]), `claim (${view}): the third try passed`).toBe(true);
			expect(fake.notices.length, `premise (${view}): not shown`).toBe(1);
			expect(allEaten([tap(win, target), swipe(win, target), hold(win, target)]), `claim (${view}): a finger passed with the notice up`).toBe(true);
			vi.advanceTimersByTime(10_000);
			expect(fake.notices[0]!.hidden, `premise (${view}): not closed`).toBe(true);
			expect(allEaten([tap(win, target), swipe(win, target), hold(win, target)]), `claim (${view}): a finger passed after it closed`).toBe(true);
		}
	});
});

describe("pen only: a gesture that starts on an edge strip is not a try", () => {
	const raw = (win: Win, ev: FakeEvent): void => {
		for (const l of win.listeners.filter((x) => x.type === ev.type && x.capture)) l.fn(ev as unknown as Event);
	};

	function stripFinger(win: Win, target: El, x: number, dy = 0, moves = 0): void {
		const id = nextId++;
		const p = (type: string, y: number): void =>
			raw(win, fakeEvent(type, target, { pointerType: "touch", pointerId: id, isPrimary: true, clientX: x, clientY: y, width: FINGER.rx * 2, height: FINGER.ry * 2 }));
		const t = (y: number) => ({ identifier: 100 + id, clientX: x, clientY: y, target, radiusX: FINGER.rx, radiusY: FINGER.ry });
		p("pointerdown", 300);
		raw(win, fakeEvent("touchstart", target, { changedTouches: [t(300)], touches: [t(300)] }));
		for (let i = 1; i <= moves; i++) {
			vi.advanceTimersByTime(20);
			const y = 300 + (dy * i) / moves;
			p("pointermove", y);
			raw(win, fakeEvent("touchmove", target, { changedTouches: [t(y)], touches: [t(y)] }));
		}
		vi.advanceTimersByTime(20);
		p("pointerup", 300 + dy);
		raw(win, fakeEvent("touchend", target, { changedTouches: [t(300 + dy)], touches: [] }));
	}

	it("N9 three taps and three swipes on a strip within 5 s show no notice, in a note with the canvas on and in reading view; three body taps then show it", () => {
		const win = new Win();
		const e = editNote(win);
		const r = readNote(win);
		turnOn();
		const host = e.scroller.parentElement as unknown as HTMLElement;
		mountPenOnlyGate(e.owner, e.scroller as unknown as HTMLElement, win as unknown as Window, () => false, { host: () => host, canvasOn: () => true });
		mountRead(win);
		for (const [view, target] of [["note", e.line], ["reading view", r.para]] as const) {
			for (let i = 0; i < 3; i++) {
				vi.advanceTimersByTime(300);
				stripFinger(win, target, 20);
			}
			for (let i = 0; i < 3; i++) {
				vi.advanceTimersByTime(300);
				stripFinger(win, target, 780, -300, 10);
			}
			expect(fake.notices.length, `claim (${view}): strip gestures counted as tries and showed the notice`).toBe(0);
		}
		taps(win, e.line, 3);
		expect(fake.notices.length, "premise: three body taps did not show the notice").toBe(1);
	});
});
