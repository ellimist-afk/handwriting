import { describe, expect, it } from "vitest";
import { INKED, judged, landed, openBrowser, type Old, type Way } from "./penOnOldPictureRig";

openBrowser();
const near = (n: number | null) => (n! % 4 ? 1.3 : 1);
const ON_LINE: Way = { at: 0, when: 100 }, FOOT: Way = { at: 0, when: 100, about: 577, foot: 30 };
const FAR: [name: string, way: Way][] = [
	...[[50, 150], [100, 150], [100, -150], [250, 150], [400, -150]].map(([when, at]): [string, Way] => [`${when} ms after the lift, ${Math.abs(at!)} px ${at! > 0 ? "under" : "above"} the fingers' line`, { at: at!, when: when! }]),
	["100 ms after it, 100 px under", { at: 100, when: 100 }],
	...[300, -300, 400, -400].map((at): [string, Way] => [`100 ms after a zoom from 40 percent, ${Math.abs(at)} px ${at > 0 ? "under" : "above"}`, { at, when: 100, from: 0.4 }]),
	["100 ms after it, 150 px under and left of the text", { at: 150, when: 100, beside: -420 }],
	["100 ms after it, 150 px under and right of the text", { at: 150, when: 100, beside: 420 }],
	["100 ms after it, 150 px under, Infinite canvas off", { at: 150, when: 100, canvas: false }],
	["100 ms after it, 150 px above, Infinite canvas off", { at: -150, when: 100, canvas: false }],
	...[50, 100].map((palm): [string, Way] => [`100 ms after it a hand's edge, and ${palm} ms later the pen`, { at: 150, when: 100, palm }]),
	["100 ms after it, a stroke that ends before the first frame", { at: 150, when: 100, long: 0 }],
	["100 ms after it, near the note's top", { at: -100, when: 100, about: 25 }],
	["100 ms after it, near the note's top, Infinite canvas off", { at: -100, when: 100, about: 25, canvas: false }],
	["100 ms after it, near the note's end", { at: 100, when: 100, about: 577 }],
	["100 ms after it, near the note's end, Infinite canvas off", { at: 100, when: 100, about: 577, canvas: false }],
	["100 ms after it, 150 px under, the headings higher than text, the note read from its top", { at: 150, when: 100, tall: true }],
	["100 ms after it, 150 px under, the headings higher than text, the note opened far down", { at: 150, when: 100, tall: true, far: true }],
	["100 ms after a zoom out and back that is painted at 100.8 percent and comes to rest at 100, 300 px under", { at: 300, when: 100, via: 0.8, to: 1.008 }],
	["with both fingers still down, 150 px under", { at: 150, when: "fingers down" }],
	["with both fingers still down, 150 px above", { at: -150, when: "fingers down" }],
	["after the first frame, 150 px under", { at: 150, when: "painted" }],
	["after the first frame, 150 px above", { at: -150, when: "painted" }],
	["100 ms after it, on the fingers' line", ON_LINE],
	["100 ms after it, on a line with a block over it that takes none of the text, that line drawn anew in between", { at: 0, when: 100, over: 226 }],
	["100 ms after it, a finger that writes, 150 px under", { at: 150, when: 100, finger: "writes" }],
];
type Landed = Awaited<ReturnType<typeof landed>>;
function handAtOncePenLater(pen: Landed, hand: Landed, say: string) {
	const [first, next] = pen.went!.pans, scroll = (s: number[]) => s.slice(0, 2), pan = (s: number[]) => s.slice(2), home = [0, 0];
	const told = `[scroll across, down, pan across, down] with a hand's edge alone ${JSON.stringify(hand.stands)}, words' left edge ${hand.left}; with a pen ${JSON.stringify(pen.stands)}, ${JSON.stringify(pen.went)}, ${pen.left}`;
	console.log(`HAND AND PEN ${told}`);
	expect(hand.stands.map(pan), `the hand's edge alone: the page is on its way home at once, and stays there: ${told}`).toEqual([home, home]);
	expect([first![1] > 100, pen.went!.strayed <= 0.5, (next?.[0] ?? 0) >= 2900], `the pen: the page stands where the zoom has left it, and the words with it, from the pen's first frame until three seconds after its lift: ${told}, ${say}`).toEqual([true, true, true]);
	expect([pan(pen.stands[2]!), Math.abs(pen.left - hand.left) <= 1], `and goes to where the hand has sent it: ${told}`).toEqual([home, true]);
	expect(pen.stands.map(scroll), `its scroll is the hand's all the time: ${told}`).toEqual(pen.stands.map(() => scroll(hand.stands[0]!)));
}
describe("the pen comes down after a zoom out", () => {
	it.each(FAR)("%s: the stroke is on the line that stood under the pen in the last painted frame, and starts where it was put", async (name, way) => {
		const { read, aimed, seen, atOnce, rest, back, say } = await judged(name, way);
		if (way.tall) expect(way.far ? read.drawn < read.above / 2 : read.drawn === read.above, `premise: ${read.drawn} of the ${read.above} headings above the fingers had been drawn before the zoom`).toBe(true);
		const far = way.at === 400, most = far ? 1.5 : 1;
		expect([seen.frames > 30, Math.abs(seen.first ?? 1e6) <= (far ? 1.5 : near(aimed.line))], `the words stand under the pen in the first new picture as they stood in the last one before, px on the screen up or down: ${say}`).toEqual([true, true]);
		expect([atOnce.bent, rest.bent, back.bent].map(px => px <= 1), `a stroke that went level is level, px on the screen: ${say}`).toEqual([true, true, true]);
		if (!way.about) expect(seen.moved, `and are not moved again in any picture until the page is at rest: ${say}`).toBeLessThanOrEqual(most);
		expect([atOnce.line, rest.line, back.line], `the line the stroke rides, at once, at rest and back at 100 percent: ${say}`).toEqual([aimed.line, aimed.line, aimed.line]);
		expect([atOnce.inLine, rest.inLine].map(px => Math.abs(px ?? 1e6) <= (far ? 2.5 : near(aimed.line))), `its first point stands in that line where the pen was put, px on the screen: ${say}`).toEqual([true, true]);
		if (!way.to) expect([atOnce.across ?? 1e6, rest.across ?? 1e6, back.across ?? 0].map(px => Math.abs(px) <= 4), `and across, by the words' left edge, px of the note: ${say}`).toEqual([true, true, true]);
		if (!way.about) expect(Math.abs(atOnce.onScreen), `and on the screen, as the pen lifts: ${say}`).toBeLessThanOrEqual(most);
		const stood = far && seen.first === 0 && seen.moved === 0;
		if (far) console.log(`400 PX UNDER: the scroll goes ${aimed.later} px of the note; the words under the pen ${seen.first} px in the first new picture and ${seen.moved} px after it, in ${seen.frames} pictures; the stroke in its line, off where it was put, ${atOnce.inLine} and ${rest.inLine} px`);
		if (stood) expect([atOnce.inLine, rest.inLine].map(px => Math.abs(px ?? 1e6) <= near(aimed.line)), `the words stood in every picture, and the stroke is on its place in the line: ${say}`).toEqual([true, true]);
		else expect(Math.abs(aimed.later), `px the page is scrolled from the pen's coming down to the third frame after its lift: ${say}`).toBeLessThanOrEqual(far ? 4 : 1);
		if (way.when === "painted") expect([aimed.scrolled, aimed.panned], `px the page went in the pen's own event: ${say}`).toEqual([0, 0]);
	}, 120_000);
	it.each<[string, Way, number]>([
		["the fingers in its first row, the pen on row 15", { at: 0, when: 100, about: 201, table: 201, in: true, row: 15 }, 0],
		["the fingers above it, headings between, the pen on row 10", { at: 0, when: 100, table: 213, row: 10 }, 0],
		["the fingers under it, headings between, the pen on row 29", { at: 0, when: 100, table: 159, row: 29 }, 0.75],
	])("a table that grows in its lower half, %s: the stroke is on the row that stood under the pen, but for what the table itself has grown between that row and its edge", async (name, way, grown) => {
		const { aimed, atOnce, rest, say } = await judged(`a table, ${name}`, way);
		expect(aimed.line, `premise: the pen was put on that row: ${say}`).toBe(-way.row!);
		expect([atOnce.inLine, rest.inLine].map(px => Math.abs(px ?? 1e6) <= 1 + grown), `its first point stands in that row where the pen was put, px on the screen: ${say}`).toEqual([true, true]);
	}, 120_000);
	it("under the note's last line, Infinite canvas off: the stroke keeps its distance to the text's end", async () => {
		const { aimed, atOnce, rest, say } = await judged("under the last line, Infinite canvas off", { ...FOOT, canvas: false });
		expect([atOnce.foot, rest.foot].map(px => Math.abs(px - aimed.foot) <= 1), `px on the screen from the last line's lower edge to the stroke, as the pen was put: ${say}`).toEqual([true, true]);
	}, 120_000);
	it.each<[string, Way]>([["under the note's last line on an infinite canvas", { ...FOOT, home: true }], ["after a change of the text", { at: 150, when: 100, type: " and more", home: true }],
		["beside the text, no ink in the pane and no line held, on an infinite canvas", { at: 150, when: 100, ink: true, inkAt: 65, aside: true }]])("%s: the pen moves the page no further than any contact does", async (name, way) => {
		const pen = await judged(name, way), { stands, aimed, under, errors, say } = pen, hand = await landed(`${name}, a hand's edge alone`, { ...way, palm: 0, alone: true, home: false });
		if (way.aside) expect([aimed.out <= 0, under.first?.inked], `premise: the text is out of the pane as the pen comes, and no ink stands in it: ${say}`).toEqual([true, []]);
		expect(errors, `errors on the page: ${say}`).toEqual([]);
		if (way.home) handAtOncePenLater(pen, hand, say);
		else expect(stands[0], `the page's scroll and pan, as under a hand: ${say}`).toEqual(hand.stands[0]);
	}, 240_000);
	it("after a turn of the wheel at rest: the pen gives the editor the focus, and the page stays where the person has scrolled it to", async () => {
		const { stands, aimed, atOnce, rest, say } = await judged("after a turn of the wheel", { at: 0, when: "painted", about: 25, wheel: 300 });
		expect([aimed.focused, stands[0]![1]! > 250], `premise: the editor did not have the focus, and the page is scrolled: ${say}`).toEqual([false, true]);
		expect([aimed.scrolled, aimed.panned, aimed.later, stands[1]![1]! - stands[0]![1]!], `px the page went in the pen's own event, and after it: ${say}`).toEqual([0, 0, 0, 0]);
		expect([atOnce.line, rest.line, atOnce.bent <= 1], `the line the stroke rides, and level: ${say}`).toEqual([aimed.line, aimed.line, true]);
	}, 120_000);
	it("a hand's edge alone moves nothing", async () => {
		const r = await landed("a hand's edge alone", { at: 150, when: 100, palm: 0, alone: true }), say = JSON.stringify(r.aimed);
		expect([r.aimed.frames, r.aimed.laid === r.aimed.line, r.atOnce.made], `premise: no frame came between, the lines painted and laid out there are two, and no stroke is made: ${say}`).toEqual([0, false, 0]);
		expect(r.stands[1], `the page stays where the hand's edge has sent it: ${say}`).toEqual(r.stands[0]);
		handAtOncePenLater(await landed("on the fingers' line, for the hand's edge", { ...ON_LINE, home: true }), r, say);
	}, 120_000);
	it.each<[string, Way]>([
		["150 px under", { at: 150, when: 100, ink: true }], ["150 px above", { at: -150, when: 100, ink: true }],
		["near the note's top, Infinite canvas off", { at: -100, when: 100, about: 25, canvas: false, ink: true }], ["near the note's end, Infinite canvas off", { at: 100, when: 100, about: 577, canvas: false, ink: true }],
		["150 px under, the text out of the pane and the ink beside it", { at: 150, when: 100, ink: true, aside: true }], ["150 px above, the text out of the pane and the ink beside it", { at: -150, when: 100, ink: true, aside: true }],
	])("%s: old ink is painted on its own lines in the first frame and later, nothing of it changes in the file, and the stroke is on the line that stood under the pen", async (name, way) => {
		const { aimed, atOnce, rest, back, old, under, later, last, say } = await judged(`old ink, ${name}`, way), count = INKED(way.about ?? 201).length, all = `${JSON.stringify([old.lines, under.lines, under.first, under.now, later.now, last.lines])}, ${say}`;
		expect([old.lines.filter(n => n !== null).length, (under.first?.inked.length ?? 0) >= 5], `premise: old ink has its lines, and stands in the pane: ${all}`).toEqual([count, true]);
		expect(aimed.out <= 0, `premise: the text is out of the pane as the pen comes, or is not: ${say}`).toBe(!!way.aside);
		for (const off of [under.first!.off, later.now!]) expect(off.map(px => Math.abs(px ?? 1e6) <= 6), `px of the note off its line's middle, in the first frame and at rest: ${all}`).toEqual(off.map(() => true));
		const tied = (o: Old) => JSON.stringify((JSON.parse(o.file) as object[]).slice(0, count));
		expect([tied(under), tied(later), tied(last)].map(f => f === tied(old)), `the old strokes in the file as they were: ${all}`).toEqual([true, true, true]);
		expect([atOnce.line, rest.line, back.line], `the line the stroke rides, at once, at rest and back at 100 percent: ${say}`).toEqual([aimed.line, aimed.line, aimed.line]);
		expect([atOnce.inLine, rest.inLine].map(px => Math.abs(px ?? 1e6) <= near(aimed.line)), `its first point stands in that line where the pen was put, px on the screen: ${say}`).toEqual([true, true]);
	}, 120_000);
	it("a finger that drags what is selected: the ink goes along with it, and not up or down", async () => {
		const { selected, aimed, atOnce, old, under, later } = await landed("a finger that drags the selected ink", { at: 100, when: 100, ink: true, beside: -75, long: 0, finger: "drags" });
		const went = (now: Old) => now.starts.map(([x, y], i) => [x - old.starts[i]![0], y - old.starts[i]![1]] as const), say = JSON.stringify([aimed, went(under), went(later)]);
		expect([selected, aimed.frames, aimed.laid === aimed.line, atOnce.made], `premise: all old ink is selected, no frame came between, the lines painted and laid out there are two, and the finger writes nothing: ${say}`).toEqual([11, 0, false, 0]);
		for (const now of [under, later]) expect(went(now).map(([x, y]) => x > 0 && Math.abs(y) <= 4), `each stroke went to the right, and not up or down, px of the note: ${say}`).toEqual(old.starts.map(() => true));
	}, 120_000);
});
