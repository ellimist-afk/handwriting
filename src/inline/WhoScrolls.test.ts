import { describe, expect, it } from "vitest";
import { othersMayScroll, scrolledByOthers, scrollUnwatched, scrollWatched, watchScroll, weScroll } from "./WhoScrolls";

function pane(scrollTop = 500) {
	const el = { scrollTop, scrollLeft: 0, scrollHeight: 5000, clientHeight: 1000, scrollWidth: 800, clientWidth: 800 };
	watchScroll(el as unknown as Element);
	return { el, of: el as unknown as Element };
}
const task = async () => { await Promise.resolve(); await Promise.resolve(); };

describe("who scrolled the page", () => {
	it("nobody watches: nothing is counted", () => {
		const { el, of } = pane();
		scrollUnwatched(of);
		el.scrollTop = 900;
		othersMayScroll(of);
		weScroll(of);
		expect([scrollWatched(of), scrolledByOthers(of)]).toEqual([false, 0]);
	});
	it.each<["scrollTop" | "scrollLeft", number]>([["scrollTop", 40], ["scrollTop", -40], ["scrollLeft", 40]])("somebody else, %s by %d px: it counts, and once", (way, px) => {
		const { el, of } = pane();
		el[way] += px;
		expect([scrolledByOthers(of), scrolledByOthers(of)]).toEqual([1, 1]);
	});
	it("the plugin or the editor, in the task that said so: it does not count, and the next one does", async () => {
		const { el, of } = pane();
		weScroll(of);
		el.scrollTop += 300;
		expect(scrolledByOthers(of), "in the middle of it").toBe(0);
		el.scrollTop += 20;
		await task();
		expect(scrolledByOthers(of), "after it").toBe(0);
		el.scrollTop += 20;
		expect(scrolledByOthers(of), "a scroll nobody has spoken of").toBe(1);
	});
	it("somebody else, and then the plugin before anybody has looked: it counts", async () => {
		const { el, of } = pane();
		el.scrollTop += 40;
		weScroll(of);
		el.scrollTop = 0;
		await task();
		expect(scrolledByOthers(of)).toBe(1);
	});
	it("the page gets shorter than the scroll: that is nobody's; the same scroll in a page that goes on is somebody's", () => {
		const { el, of } = pane(4000);
		el.scrollHeight = 4200; el.scrollTop = 3200;
		expect(scrolledByOthers(of)).toBe(0);
		el.scrollTop = 3000;
		expect(scrolledByOthers(of)).toBe(1);
	});
	it("a wheel or a finger of the browser's counts before anything has moved", () => {
		const { of } = pane();
		othersMayScroll(of);
		expect(scrolledByOthers(of)).toBe(1);
	});
});
