import { describe, expect, it } from "vitest";
import { codeOnly } from "../CodeOnly";
import { INK_SURFACES, INLINE_PEN_CALLBACKS, type InkSurface, type InkSurfaceId } from "./InkSurfaces";
import { installedParts, ledgerDiff, surfaceCode as surfaceCodeOfScan, surfaceFiles, unlistedSiblings } from "./surfaceFiles.testutil";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

function surfaceRaw(file: string): string {
	return ALL_TS[file] ?? "";
}
function surfaceText(file: string): string {
	const text = ALL_TS[file];
	if (text === undefined) throw new Error(`ink surface file not in the source scan: ${file}`);
	return codeOnly(text);
}
function surfaceCode(surface: InkSurface): string {
	return surfaceFiles(surface.id).map(surfaceText).join("\n");
}

const ALL_IDS = INK_SURFACES.map((s) => s.id);

interface SurfaceRule {
	readonly rule: string;
	readonly markers: readonly string[];
	readonly on: readonly InkSurfaceId[];
	readonly exempt: Partial<Record<InkSurfaceId, string>>;
}

const RULES: readonly SurfaceRule[] = [
	{
		rule: "an erasing surface shows what the eraser is about to take",
		markers: ["this.showEraserCursor("],
		on: ["note", "pdf", "slides", "board"],
		exempt: {
			penlab:
				"has no eraser at all - its own header: \"No file, no persistence, no text, no eraser\". It is a probe for the stroke pipeline",
			demo: "ships on the website, not in the plugin. One tool, no modes and no eraser, so there is nothing to show the reach of",
		},
	},
	{
		rule: "a lasso surface shows what the tip is about to select",
		markers: ["this.showLassoCursor("],
		on: ["note", "pdf"],
		exempt: {
			penlab:
				"no lasso and no selection of any kind - its own header: \"No file, no persistence, no text, no eraser\". It is a probe for the stroke pipeline",
			demo: "no TipMode on the site - one tool, chosen by its own buttons, and no eraser, lasso, pan or space",
			slides:
				"no lasso on a deck at all - `eraserIntent`'s own comment says so out loud (\"slides ink has no lasso yet\"), and a held barrel button falls through to the tip here rather than selecting. There is no selection model, no clipboard path and no marquee for a reticle to precede. Note that this surface DOES honour TipMode's eraser member, so its exemption here is about the missing gesture and not about the mode system",
			board:
				"no lasso and no selection on a board: a pen button set to lasso makes no ink, erases nothing and selects nothing (`BoardInkPath.down` returns on any intent but ink or erase). Its eraser does honour TipMode, so this exemption is about the missing gesture",
		},
	},
	{
		rule: "a pan surface shows that the tip is panning, not marking",
		markers: ["this.beginPanDragCursor("],
		on: ["note", "pdf"],
		exempt: {
			penlab: "no tip mode; the lab draws with a fixed nib on purpose",
			demo: "no TipMode on the site - one tool, chosen by its own buttons, and no eraser, lasso, pan or space",
			slides:
				"no pan MODE, and nothing to pan. `.slides` is laid out at the logical deck size and then scaled to fit the viewport (S3, its own header), so the whole slide is on screen by construction and there is no off-screen region a tip could drag into view. TipMode's `pan` member reaches this surface's pen-down arm as no branch at all",
			board:
				"no pan MODE on a board: the pan tip mode makes no ink and moves neither the cards nor the camera (`BoardInkPath.down` returns on it), so the tip never pans for a cursor to show. Fingers and the board's own controls pan as stock",
		},
	},
	{
		rule: "an insert-space surface shows the seam the tip is about to cut",
		markers: ["this.showSpaceCursor("],
		on: ["note", "pdf"],
		exempt: {
			penlab: "no tip mode; the lab draws with a fixed nib on purpose",
			demo: "no TipMode on the site - one tool, chosen by its own buttons, and no eraser, lasso, pan or space",
			slides:
				"no insert-space on a deck. A section is a fixed-size page created up front and never re-created (S2, its own header); nothing here moves rows to make room for ink, and TipMode's `space` member reaches this surface's pen-down arm as no branch at all",
			board:
				"no insert-space on a board: the space tip mode makes no ink and moves nothing (`BoardInkPath.down` returns on it), and a board has no rows to open a seam between",
		},
	},
	{
		rule: "the reticle watchdog is the pen's guard, and a mouse is exempt from it",
		markers: ['pointerType === "mouse" || (pointerType === undefined && this.mouseStroke)'],
		on: ["note", "pdf"],
		exempt: {
			penlab:
				"draws no reticle of any kind - its own header: \"No file, no persistence, no text, no eraser\". It is a probe for the stroke pipeline, and a probe with a fixed nib has no ring to strand",
			demo: "no reticle on the site: one tool chosen by its own buttons, no hover mark under the pointer, and so no timer that could take one away",
			slides:
				"carries the rule in its own code, not through this marker, which is the note's in-gesture predicate. The one thing a hover paints here is the eraser ring in Eraser mode (`hoverEraserRing`, SlidesPointerPath.ts), and its watchdog (`watchEraserHover`) is armed for a pen's hover only: no wait ever takes a mouse's hover ring off, which goes at its leave, or when a hover would no longer show it (`checkEraserRing`: the tool, mouse ink or the pen cursor setting changed). A contact's ring is on no wait either, so there is no in-gesture case for the predicate to answer",
			board:
				"carries the rule in its own code, not through this marker, which is the note's in-gesture predicate. A mouse's hover paints one thing here, the eraser ring in Eraser mode; a pen's also paints the dot and the lasso ring. The wait in `BoardEraserRing.check`, run once a frame, takes off a pen's hover mark only: no wait ever takes a mouse's off, which goes at its leave, or when a hover would no longer show it (the same check: the tool, mouse ink or the pen cursor setting changed, or the board moved). A contact's ring is on no wait either, so there is no in-gesture case for the predicate to answer",
		},
	},
	{
		rule: "pen-contact arbitration is shared, not re-implemented",
		markers: ["penContactIntent("],
		on: ["note", "pdf", "slides", "board"],
		exempt: {
			penlab: "not user-reachable, and no tip mode; it is a probe for the stroke pipeline",
			demo: "ships on the website, not in the plugin. One tool, no modes and no eraser, so there is no contact to arbitrate",
		},
	},
	{
		rule: "the strip steps aside at pen contact",
		markers: ["stripPenDown("],
		on: ["note", "pdf"],
		exempt: {
			penlab: "constructs no MobileTools strip",
			demo: "constructs no MobileTools strip - the site has no plugin chrome at all",
			slides:
				"constructs no MobileTools strip - a presentation carries no plugin chrome of any kind, and the three canvases this surface does mount over `.reveal` are `pointer-events: none` by design, so there is nothing here for a pen contact to have to step around",
			board: "constructs no MobileTools strip, so nothing has to step aside at a pen contact",
		},
	},
	{
		rule: "the strip returns at pen lift",
		markers: ["stripPenUp("],
		on: ["note", "pdf"],
		exempt: {
			penlab: "constructs no MobileTools strip",
			demo: "constructs no MobileTools strip - the site has no plugin chrome at all",
			slides:
				"constructs no MobileTools strip, so nothing stood aside at contact and nothing has to come back at lift - the other half of the row above, exempt for the same single reason",
			board: "constructs no MobileTools strip, so nothing stood aside at contact and nothing has to come back at lift",
		},
	},
	{
		rule: "a pane that changes document in place abandons the router's stroke",
		markers: ["abandonActiveStroke("],
		on: ["note", "pdf"],
		exempt: {
			penlab:
				"not user-reachable and shows no document, so there is no in-place file switch to strand a contact across",
			demo: "ships on the website with no router and one document; nothing swaps out from under a stroke",
			slides:
				"no router here to call `abandonActiveStroke(` on, and the exposure it guards is closed the deck's own way: a slide change commits the stroke to the slide it was drawn on. `remount()` (SlidesMount.ts:53-58) calls `endStrokeForSlideChange()` (SlidesBind.ts:298-307) before `layers.index` moves, and that ends the live stroke through `commitStroke` against the OLD index, clearing the live layers. The KEYBOARD, which S4 leaves alive, is the way a slide changes mid-stroke, and it lands here too. Pinned by SlidesInkSurface.test.ts's \"commits to the OLD slide, clears the live layers, and repaints the new one\" (SlidesInkSurface.test.ts:2564-2588)",
			board:
				"no router of that family to call it on (BoardPenRouter is its own), and a board ends a cut-off contact the other way on purpose: switching to another board in the same leaf ends the stroke and saves it. `BoardInkPath.cancel` runs the same end as a lift, pinned by BoardInkPath.test.ts's \"a contact cut off before its lift (leaf switch, pointercancel) is saved with what was drawn\"",
		},
	},
	{
		rule: "the keyboard follows a claimed pen",
		markers: ["focusClaimedPenEditor(", "stripPenFocus("],
		on: ["note", "pdf"],
		exempt: {
			penlab: "not user-reachable; no keys are bound to it",
			demo: "no editor and no pane focus to claim; the site is a canvas on a static page",
			slides:
				"answers this rule's QUESTION through its own mechanism rather than failing to answer it, the way penlab answers the move-events row below. There is no editor and no workspace pane here to give focus back to; what a claimed pen must not cost this surface is REVEAL's keyboard, and two rules protect it - S4 (`preventDefault` at pen-down and never `stopPropagation`, so the contact still bubbles and Reveal's focus plugin keeps the deck) and `ensureDeckFocused()`, run in the capture phase on every contact, which focuses `.reveal` first and blurs a contenteditable still holding focus outside it when the focus will not take",
			board:
				"answers this rule's QUESTION through its own mechanism, the slides way. There is no editor of the board's own to focus; what a claimed pen must not cost is the board's undo key. `claimBoardKeys`, run by BoardPenRouter at every ink contact, makes the board's leaf the active one and blurs a note or card editor still holding focus, so Ctrl+Z after board ink undoes the ink and leaves the text alone. The contact itself still never reaches the board",
		},
	},
	{
		rule: "marks the pen seen, so the strip can appear",
		markers: ["markPenSeen("],
		on: ["note", "pdf"],
		exempt: {
			penlab: "the strip is not mounted here, and nothing opens it",
			demo: "no strip to reveal, and no session-scoped pen state on the site",
			slides:
				"the strip is not mounted here, so there is no visibility question to answer. Worth a reader knowing rather than acting on: the claim is process-global (PenToolsMode.ts), so a pen used only ever on a deck teaches the note surface nothing about itself",
			board: "constructs no MobileTools strip, so there is no strip visibility for a pen-seen claim to drive",
		},
	},
	{
		rule: "claims pen HARDWARE, which is not the same claim as visibility",
		markers: ["markPenHardwareSeen("],
		on: ["note", "pdf"],
		exempt: {
			penlab:
				"mounts no strip and nothing opens it; its fixed nib is the instrument, not a tool the user picks",
			demo: "no strip lights to drive; nothing on the site changes when a pen is present",
			slides:
				"mounts no strip, so it builds no nib button and has no light for a hardware answer to feed. The nib on a deck is read out of the host at each pen-down (`this.host.nib()`) rather than lit on a toolbar of its own",
			board:
				"constructs no MobileTools strip, so it builds no nib button and has no light for a hardware claim to feed. The nib is read from the host at each pen-down (`this.host.nib()`)",
		},
	},
	{
		rule: "the pen-seen claim is gated on the pointer type",
		markers: ['pointerType === "pen"'],
		on: ["note", "pdf"],
		exempt: {
			penlab: "marks no pen seen - see the row above",
			demo: "reads `e.pointerType` at pen-down for the mouse device mark, but has no pen-seen claim to gate",
			slides:
				"reads `pointerType` throughout `claimsContact` and `eraserIntent`, including the literal this row matches on, but has no pen-seen claim of any kind for a gate to be about - see the two rows above. The gate it does carry decides whether the contact is CLAIMED, which is not the claim this rule is named for",
			board:
				"makes no pen-seen claim of any kind for a gate to be about - see the two rows above. BoardPenRules reads the pointer type to decide who gets the event, which is not this claim",
		},
	},
	{
		rule: "the strip rises for any pointer that can ink, through one shared predicate",
		markers: ["pointerRaisesPenTools("],
		on: ["note", "pdf"],
		exempt: {
			penlab: "mounts no strip and nothing opens it; no toolbar to raise here either",
			demo: "MECHANICAL, twice over. It has no hover path to gate: it binds pointerdown/move/up/cancel and nothing else, and `move()` returns on its first line unless the pointer is the captured, actively-drawing one - so a hovering pen or mouse is dropped before its type is ever read. And the predicate cannot reach here: `pointerRaisesPenTools` lives in PenToolsMode.ts, which is not in the site bundle - build-site.mjs bundles src/site/DemoInk.ts as the sole entry point and that import graph is camera/coordinates plus src/ink only. Importing it would drag PenToolsMode's module-level mode and penSeen, and MouseInk behind them, into a static page with no settings layer to source either from",
			slides:
				"does mount a MobileTools strip (SlidesTools.ts, through the host's `mountTools`), and a pen raises it: `onPointerDown` and `onPointerMove` (SlidesPointerPath.ts) call `markPenHardwareSeen()` for a pen, down or in the air. It is not listed as carrying this row because it never asks the row's predicate: no `pointerRaisesPenTools(` is in the deck's code, so a mouse hovering a deck raises nothing, with mouse ink on or off. The one other thing a hover does here is show the eraser ring in Eraser mode (`hoverEraserRing`), which raises nothing",
			board:
				"does mount a MobileTools strip (BoardTools.ts, by the controller), and a hover raises it: `listenForPenHover` (BoardController.ts) marks pen hardware for a pen and asks this row's own predicate for any other pointer, so a mouse that inks raises the strip and one that does not raises nothing. The marker is in the board's code; the board stays in this list only because this cut does not move rows. The router's hover also goes to the eraser ring, which raises nothing",
		},
	},
	{
		rule: "hears a Pen-toolbar change that no pointer caused",
		markers: ["onPenToolsChanged("],
		on: ["pdf"],
		exempt: {
			note: "it owns the OTHER mechanism rather than lacking this one: `instances` and `refreshPenToolsAll` both live in InkOverlay.ts, and every call site in main.ts that moves the mode calls the fan-out on the next line. Subscribing here as well would refresh every open note twice per change",
			penlab: "mounts no strip and nothing opens it; there is no toolbar here to show or hide",
			demo: "there is no Pen-toolbar mode on the site to hear a change to. The only things that announce one are `setPenToolsMode` and `markPenSeen` (PenToolsMode.ts), both plugin-settings paths, and the site has neither a settings layer nor a plugin instance. The subscription would also be unhonourable here: it returns an unsubscribe a surface MUST call at teardown, and the demo has no teardown at all - `boot()` runs once per page load, adds its listeners and removes none, and InkDemo lives until the page unloads",
			slides:
				"mounts no MobileTools strip, so a Pen-toolbar change has nothing on this surface to create or destroy. The only pen chrome a deck has is the host's nib, which this surface re-reads at every pen-down (`this.host.nib()`) rather than holding across a change and needing to hear about one",
			board:
				"constructs no MobileTools strip, so a Pen-toolbar change has nothing on a board to create or destroy. The nib is re-read from the host at every pen-down (`this.host.nib()`)",
		},
	},
	{
		rule: "reads the tip mode",
		markers: ["tipMode()"],
		on: ["note", "pdf", "slides", "board"],
		exempt: {
			penlab: "no tip mode; the lab draws with a fixed nib on purpose",
			demo: "no TipMode on the site - one tool, chosen by its own buttons, and no eraser, lasso, pan or space",
		},
	},
	{
		rule: "honours the mouse-ink setting",
		markers: ["mouseInkEnabled("],
		on: ["note", "pdf", "slides", "board"],
		exempt: {
			penlab: "the lab surface is ours, and a mouse is a valid input to it",
			demo: "no settings layer exists on the site, so the accessor cannot reach it; a mouse always inks here by design, which is the point of a demo",
		},
	},
	{
			rule: "a surface counts its stroke's move events",
			markers: ['recordEvent("move"'],
			on: ["note", "pdf"],
			exempt: {
				penlab:
					"already counts its stroke's move events, just not through this call - its own onPenMove assigns the coalesced count to `this.lastCoalesced`, live in its own overlay's `Coalesced:` line - and it never constructs a StrokeMetrics at all (grep: zero hits in this file), so there is no instance here for `recordEvent(\"move\"` to be called on",
				demo: "no metrics system of any kind to fall silent in - DemoInk.ts imports no StrokeMetrics and builds none, and its own pointerdown/pointermove/pointerup/pointercancel handlers carry no diagnostics whatsoever",
				slides:
					"already counts its stroke's move events, just not through this call - it constructs no StrokeMetrics at all (grep: zero hits for StrokeMetrics in this file), so there is no instance here for `recordEvent(\"move\"` to be called on. Its own `SlidesMoveTrace` is the instrument: `markHandlerStart`/`endHandler` wrap every pointermove, `countSamples` counts each coalesced batch and `countLayoutRead` counts the forced layouts, and the line it prints at stroke end is the move-rate figure this surface actually has",
				board:
					"no metrics system to fall silent in: nothing in src/board constructs a StrokeMetrics or calls recordEvent (grep: zero hits), so there is no move-rate figure on a board to go wrong",
			},
		},
	{
		rule: "the tap floor lives at the nib, not at the caller",
		markers: ["contactHalfWidth("],
		on: ["note", "pdf", "slides", "board"],
		exempt: {
			penlab:
				"the lab exists so its head and its ribbon CAN disagree - that disagreement is what it is for, and holding it to the shared floor would remove the instrument",
			demo: "MECHANICAL, not policy: the demo has no wet head layer at all - it draws through `drawStroke` only, with no `drawHead` and no TailRenderer, so there is no head to floor. A tap renders through the committed path, whose own `applyEndTaper` returns early below one nib width of travel (InkShape.ts, 'the honest shape is the nib itself'), so the thin-speck defect this rule exists to prevent is unreachable here",
		},
	},
	{
		rule: "Escape hands the tip back to the nib from a held mode (pan, lasso or space)",
		markers: [
			"if (peelInkEscapeFloor(event)) return true;",
			"if (peelInkEscapeFloor(ev)) return;",
		],
		on: ["note", "pdf"],
		exempt: {
			penlab:
				"no tip mode; the lab draws with a fixed nib on purpose, and it wires no keydown listener of any kind (grep: zero hits for keydown/KeyDown/Escape in PenLabView.ts)",
			demo: "no TipMode on the site - one tool, chosen by its own buttons, and no eraser, lasso, pan or space - and it wires no keydown listener of any kind (grep: zero hits for keydown/KeyDown/Escape in DemoInk.ts)",
			slides:
				"none of the three modes this row names reaches a deck - no pan, no lasso, no insert-space - so there is no held mode of that kind to hand back, and this surface wires no keydown listener at all (grep: zero hits for keydown across SlidesInkSurface.ts's addEventListener calls; the three mentions are prose about REVEAL's handler). Deliberate rather than forgotten: Escape is Reveal's own close-the-presentation key and intercepting it would cost the reader the way out. The one held mode that does reach here is eraser, and it survives the deck rather than stranding anyone - the note surface's own Escape branch releases it the moment the presentation closes, since `tipMode` is process-global",
			board:
				"none of the three modes this row names does anything on a board - no lasso, and the pan and space tip modes make no ink and move nothing (`BoardInkPath.down` returns on them) - so the tip is never held in such a mode here, and src/board wires no keydown listener (grep: zero hits)",
		},
	},
	{
		rule: "Ctrl/Cmd+C and +X copy or cut a live lasso selection",
		markers: ['k === "c" || k === "x"', 'key === "c" || key === "x"'],
		on: ["note", "pdf"],
		exempt: {
			penlab:
				'no lasso and no selection of any kind - its own header: "No file, no persistence, no text, no eraser" - and it wires no keydown listener at all (grep: zero hits for keydown/KeyDown/ctrlKey in PenLabView.ts)',
			demo: "no TipMode and no lasso on the site - one tool, chosen by its own buttons - and it wires no keydown listener at all (grep: zero hits for keydown/KeyDown/ctrlKey in DemoInk.ts)",
			slides:
				"no lasso and no selection of any kind on a deck to copy or cut - `eraserIntent`'s own comment says so out loud, and a held barrel button falls through to the tip here rather than selecting - and this surface wires no keydown listener at all, so there is no key branch to divide by selection type in the first place",
			board:
				"no lasso and no selection of a board's ink to copy or cut, and src/board wires no keydown listener (grep: zero hits for keydown in src/board)",
		},
	},
	{
		rule: "a pen stroke draws the predicted tail ahead of the nib",
		markers: ["buildTail("],
		on: ["note", "pdf", "board"],
		exempt: {
			slides:
				"MISSING, not inapplicable. A deck takes real pen strokes with the stroke prediction setting on by default, and draws no tail ahead of the nib (SlidesPointerPath.ts: \"there is no prediction\"). Left open on purpose",
			penlab: "a probe for the stroke pipeline, not a writing surface; it draws no tail ahead of the nib",
			demo: "ships on the website, not in the plugin, and has no stroke prediction setting to honour",
		},
	},
];

describe("ink surfaces - the registry describes the tree it claims to", () => {
	it.each(INK_SURFACES)("$id: its files are where it says they are", (surface) => {
		for (const file of surfaceFiles(surface.id)) expect(surfaceText(file).length, file).toBeGreaterThan(0);
	});

	it.each(INK_SURFACES)("$id: constructs the router family it is filed under", (surface) => {
		const text = surfaceCode(surface);
		if (surface.router === "none") {
			expect(text, `${surface.id} constructs InlinePenRouter`).not.toContain("new InlinePenRouter(");
			expect(text, `${surface.id} constructs PointerRouter`).not.toContain("new PointerRouter(");
			return;
		}
		const other = surface.router === "InlinePenRouter" ? "PointerRouter" : "InlinePenRouter";
		expect(text, `${surface.id} does not construct ${surface.router}`).toContain(
			`new ${surface.router}(`
		);
		expect(text, `${surface.id} also constructs ${other}`).not.toContain(`new ${other}(`);
	});

	it.each(INK_SURFACES)("$id: mountsStrip matches whether it mentions MobileTools", (surface) => {
		expect(surfaceText(surface.stripFile ?? surface.file).includes("MobileTools")).toBe(surface.mountsStrip);
	});

	it("the glob found a source tree, not an empty one", () => {
		expect(Object.keys(ALL_TS).length).toBeGreaterThan(100);
	});
});

describe("ink surfaces - the shared callbacks are still wired twice", () => {
	const inline = INK_SURFACES.filter((s) => s.router === "InlinePenRouter");

	it("there are exactly two InlinePenRouter surfaces", () => {
		expect(inline.map((s) => s.id)).toEqual(["note", "pdf"]);
	});

	it.each(inline)("$id wires every shared callback itself", (surface) => {
		const text = surfaceCode(surface);
		for (const cb of INLINE_PEN_CALLBACKS) {
			expect(text, `${surface.id} does not wire ${cb}`).toContain(`${cb}:`);
		}
	});
});

describe("ink surfaces - every rule is ruled on for every surface", () => {
	it.each(RULES)("$rule: the ledger is total", (rule) => {
		const ruled = new Set<string>([...rule.on, ...Object.keys(rule.exempt)]);
		const unruled = ALL_IDS.filter((id) => !ruled.has(id));
		expect(
			unruled,
			`no ruling for ${unruled.join(", ")} on "${rule.rule}" - carry it or exempt it with a reason`
		).toEqual([]);
	});

	it.each(RULES)("$rule: no surface is both carried and exempt", (rule) => {
		const both = rule.on.filter((id) => id in rule.exempt);
		expect(both, `contradictory ruling for ${both.join(", ")}`).toEqual([]);
	});

	it.each(RULES)("$rule: every exemption carries a reason", (rule) => {
		for (const [id, reason] of Object.entries(rule.exempt)) {
			expect((reason ?? "").trim().length, `${id} is exempt with no reason`).toBeGreaterThan(20);
		}
	});

	it.each(RULES)("$rule: names only surfaces that exist", (rule) => {
		const known = new Set<string>(ALL_IDS);
		for (const id of [...rule.on, ...Object.keys(rule.exempt)]) {
			expect(known.has(id), `"${rule.rule}" names unknown surface ${id}`).toBe(true);
		}
	});
});

describe("ink surfaces - each rule reaches every surface that carries it", () => {
	for (const rule of RULES) {
		for (const id of rule.on) {
			const surface = INK_SURFACES.find((s) => s.id === id)!;
			it(`${rule.rule} - present on ${id}`, () => {
				const text = surfaceCode(surface);
				const found = rule.markers.filter((m) => text.includes(m));
				expect(
					found.length,
					`${surface.file} carries none of: ${rule.markers.join(", ")}`
				).toBeGreaterThan(0);
			});
		}
	}
});

const VISIBILITY_CLAIM = "markPenSeen(";
const HARDWARE_CLAIM = "markPenHardwareSeen(";
function codeLines(text: string): string[] {
	return text
		.split(/\r?\n/)
		.filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
}

describe("ink surfaces - visibility and hardware are separate claims", () => {
	const stripSurfaces = INK_SURFACES.filter((s) => s.mountsStrip);

	it("there are strip surfaces to check at all", () => {
		expect(stripSurfaces.map((s) => s.id)).toEqual(["note", "pdf", "slides", "board"]);
	});

	it.each(stripSurfaces)(
		"$id: a surface that claims strip visibility also claims pen hardware",
		(surface) => {
			const lines = codeLines(surfaceCode(surface));
			const visibility = lines.filter((l) => l.includes(VISIBILITY_CLAIM)).length;
			const hardware = lines.filter((l) => l.includes(HARDWARE_CLAIM)).length;
			if (visibility === 0 && hardware === 0) return;
			expect(
				hardware,
				`${surface.file} claims strip visibility (${VISIBILITY_CLAIM}) but never claims pen ` +
					`hardware (${HARDWARE_CLAIM}) - its nib buttons cannot light for a pen user`
			).toBeGreaterThan(0);
		}
	);

	it.each(INK_SURFACES)("$id: every hardware claim is gated on the pointer type", (surface) => {
		const claims = codeLines(surfaceCode(surface)).filter((l) => l.includes(HARDWARE_CLAIM));
		const ungated = claims.filter((l) => !/pointerType === "pen"\)\s*markPenHardwareSeen\(/.test(l));
		expect(
			ungated,
			`${surface.file} claims pen hardware without a pointer-type gate on the same line`
		).toEqual([]);
	});

	it("the strip surfaces gate contact and hover hardware claims", () => {
		const counts = stripSurfaces.map((s) => ({
			id: s.id,
			sites: codeLines(surfaceCode(s)).filter((l) => l.includes(HARDWARE_CLAIM)).length,
		}));
		expect(counts).toEqual([
			{ id: "note", sites: 3 },
			{ id: "pdf", sites: 2 },
			{ id: "slides", sites: 2 },
			{ id: "board", sites: 2 },
		]);
	});
});

describe("ink surfaces - the registry is derived from the tree, not maintained by hand", () => {
	const surfaceOf = (f: string): string =>
		INK_SURFACES.find((s) => surfaceFiles(s.id).includes(f))?.file ?? f;
	const built = [
		...new Set(
			Object.keys(ALL_TS)
				.filter((f) => !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
				.filter((f) => codeOnly(ALL_TS[f]!).includes("new StrokeBuilder("))
				.map(surfaceOf)
		),
	].sort();

	it("every file that builds a stroke is in INK_SURFACES", () => {
		const listed = INK_SURFACES.map((s) => s.file).sort();
		expect(built, "a file constructs a StrokeBuilder and is not a named surface").toEqual(
			listed
		);
	});

	it("every surface in INK_SURFACES really builds a stroke", () => {
		for (const s of INK_SURFACES) {
			expect(
				surfaceFiles(s.id).some((f) => codeOnly(surfaceRaw(f)).includes("new StrokeBuilder(")),
				`${s.file} is listed as a surface but constructs no StrokeBuilder`
			).toBe(true);
		}
	});

	it("mountsStrip is derived, not asserted", () => {
		const buildsOne = Object.keys(ALL_TS)
			.filter((f) => !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
			.filter((f) => codeOnly(ALL_TS[f]!).includes("new MobileTools("))
			.sort();
		const mounts = buildsOne.filter((f) => !codeOnly(ALL_TS[f]!).includes("preview: true"));
		const claimed = INK_SURFACES.filter((s) => s.mountsStrip)
			.map((s) => s.stripFile ?? s.file)
			.sort();
		expect(mounts).toEqual(claimed);
		expect(buildsOne.filter((f) => !mounts.includes(f))).toEqual([
			"/src/inline/FoldOrderControl.ts",
		]);
	});
});

describe("ink surfaces - the ledger's parts are held to the tree, not to memory", () => {
	const PARTS_WITHOUT_INSTALL: Readonly<Record<string, string>> = {
		"/src/slides/SlidesSections.ts": "pure functions the slides surface imports and re-exports; nothing is installed on SlidesDeck",
		"/src/slides/SlidesStrokeSession.ts": "pure stroke session state machine the slides surface imports and re-exports; nothing is installed on SlidesDeck",
		"/src/slides/SlidesContact.ts": "pure contact and eraser helpers the slides surface imports and re-exports; nothing is installed on SlidesDeck",
		"/src/slides/SlidesController.ts": "module-level controller the slides surface re-exports; nothing is installed on SlidesDeck",
		"/src/inline/InkOverlayToolState.ts": "module tool and setting state the note surface imports and re-exports; nothing is installed on InkOverlayPlugin",
		"/src/inline/InkOverlayRegistry.ts": "module registry the note surface imports and re-exports; nothing is installed on InkOverlayPlugin",
		"/src/inline/InkOverlayConstants.ts": "module constants and small helpers the note surface imports and re-exports; nothing is installed on InkOverlayPlugin",
		"/src/inline/InkOverlayAttachedLayer.ts": "attached ink layer class the note surface constructs; nothing is installed on InkOverlayPlugin",
		"/src/board/BoardPenRouter.ts": "the board's pen router, which hands BoardInkPath its contacts; nothing is installed on BoardInkPath",
		"/src/board/BoardPenRules.ts": "pure rules the board's router reads to decide who gets each event; nothing is installed on BoardInkPath",
		"/src/board/BoardController.ts": "the board's controller, which builds BoardInkPath and makes the board's pen claims; nothing is installed on BoardInkPath",
		"/src/blocks/BlockPenContact.ts": "pen contact class for a handwriting block that the note pen path starts; nothing is installed on InkOverlayPlugin",
		"/src/inline/InkOverlayBlockLasso.ts": "lasso helpers for a handwriting block that the note pen path, lasso, ops and clipboard files call; nothing is installed on InkOverlayPlugin",
		"/src/blocks/BlockLassoContact.ts": "lasso contact class for a handwriting block that the note pen path starts; nothing is installed on InkOverlayPlugin",
	};
	const treeFiles = Object.keys(ALL_TS);

	it.each(INK_SURFACES)("$id: parts are exactly the files its install lines name", (surface) => {
		const derived = installedParts(surfaceText(surface.file), surface.file);
		const { missing, ghost } = ledgerDiff(derived, surface.parts ?? [], PARTS_WITHOUT_INSTALL);
		expect(missing, `${surface.id}: installed on the prototype by ${surface.file} but not in parts`).toEqual([]);
		expect(ghost, `${surface.id}: in parts, but no install line names it and it has no exception`).toEqual([]);
	});

	it.each(INK_SURFACES)("$id: every file named like the surface file is listed", (surface) => {
		expect(
			unlistedSiblings(treeFiles, surfaceFiles(surface.id), surface.file),
			`${surface.id}: a file named like ${surface.file} is in the tree and not in the ledger`
		).toEqual([]);
	});

	it("the install rule is not vacuous: the note surface installs parts", () => {
		const note = INK_SURFACES.find((s) => s.id === "note")!;
		const derived = installedParts(surfaceText(note.file), note.file);
		expect(derived.length).toBeGreaterThan(0);
		expect(derived.length).toBe((note.parts ?? []).filter((part) => !(part in PARTS_WITHOUT_INSTALL)).length);
	});

	describe("fixtures", () => {
		const SRC = [
			'import { installA } from "./FooA";',
			'import { installB as installBee, type Other } from "./sub/FooB";',
			'import { installC } from "../up/FooC.ts";',
			"// installGhost(Foo.prototype);",
			"/* installGhost2(Foo.prototype); */",
			"installA(Foo.prototype);",
			"installBee(Foo.prototype);",
			"installC(Foo.prototype);",
		].join("\n");

		it("installedParts resolves each install call through the file's imports, comments blanked", () => {
			expect(installedParts(codeOnly(SRC), "/src/x/Foo.ts")).toEqual([
				"/src/up/FooC.ts",
				"/src/x/FooA.ts",
				"/src/x/sub/FooB.ts",
			]);
		});

		it("installedParts throws on an install call with no import, rather than skipping it", () => {
			expect(() => installedParts("installLost(Foo.prototype);", "/src/x/Foo.ts")).toThrow(/installLost/);
		});

		it("ledgerDiff names a missing part and a ghost part, and honours an exception", () => {
			const derived = ["/src/x/FooA.ts", "/src/x/sub/FooB.ts"];
			expect(ledgerDiff(derived, ["/src/x/FooA.ts", "/src/x/Gone.ts"])).toEqual({
				missing: ["/src/x/sub/FooB.ts"],
				ghost: ["/src/x/Gone.ts"],
			});
			expect(ledgerDiff(derived, [...derived, "/src/x/Plain.ts"], { "/src/x/Plain.ts": "plain functions" })).toEqual({
				missing: [],
				ghost: [],
			});
			expect(ledgerDiff(derived, derived)).toEqual({ missing: [], ghost: [] });
		});

		it("surfaceCode (the shared helper) joins the ledger's files in order, blanks comments, normalises CRLF, and throws on a missing file", () => {
			const files = surfaceFiles("note");
			expect(files.length, "premise: the note surface has a file and parts").toBeGreaterThan(1);
			const scan: Record<string, string> = {};
			files.forEach((f, i) => {
				scan[f] = `// ${f}\r\nconst marker${i} = 1;`;
			});
			const out = surfaceCodeOfScan("note", scan);
			expect(out).not.toContain("\r");
			const at = files.map((f, i) => {
				expect(out, `marker of ${f}`).toContain(`const marker${i} = 1;`);
				expect(out, `comment of ${f} blanked`).not.toContain(f);
				return out.indexOf(`const marker${i} = 1;`);
			});
			expect(at, "ledger order").toEqual([...at].sort((a, b) => a - b));
			const last = files[files.length - 1]!;
			const missing = { ...scan };
			delete missing[last];
			expect(() => surfaceCodeOfScan("note", missing)).toThrow(last);
		});

		it("unlistedSiblings flags a same-stem file and skips tests, testutils, other dirs and other stems", () => {
			const tree = [
				"/src/x/Foo.ts",
				"/src/x/FooA.ts",
				"/src/x/FooZ.ts",
				"/src/x/FooA.test.ts",
				"/src/x/FooA.testutil.ts",
				"/src/x/Other.ts",
				"/src/y/FooQ.ts",
			];
			expect(unlistedSiblings(tree, ["/src/x/Foo.ts", "/src/x/FooA.ts"], "/src/x/Foo.ts")).toEqual(["/src/x/FooZ.ts"]);
			expect(unlistedSiblings(tree, ["/src/x/Foo.ts", "/src/x/FooA.ts", "/src/x/FooZ.ts"], "/src/x/Foo.ts")).toEqual([]);
		});
	});
});

describe("ink surfaces - the comment stripper cannot fail open", () => {
	it("blanks a block comment", () => {
		expect(codeOnly("/* contactHalfWidth( */ x").includes("contactHalfWidth(")).toBe(false);
	});

	it("blanks a line comment", () => {
		expect(codeOnly("// contactHalfWidth(\nx").includes("contactHalfWidth(")).toBe(false);
	});

	it("leaves real code alone", () => {
		expect(codeOnly("a.contactHalfWidth(b)").includes("contactHalfWidth(")).toBe(true);
	});

	it("preserves length and line count", () => {
		const src = "/* aa */\n// bb\ncode";
		expect(codeOnly(src)).toHaveLength(src.length);
		expect(codeOnly(src).split("\n")).toHaveLength(src.split("\n").length);
	});
});
