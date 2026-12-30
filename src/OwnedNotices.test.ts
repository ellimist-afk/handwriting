import { describe, expect, it } from "vitest";
import mainSrc from "./main.ts?raw";
import hostSrc from "./ink/InkPresetHost.ts?raw";
import { codeOnly } from "./CodeOnly";
import { ownedNoticeHiders } from "./OwnedNotices";

const mainCode = codeOnly(mainSrc);
const hostCode = codeOnly(hostSrc);

function occurrences(src: string, needle: string): number {
	return src.split(needle).length - 1;
}

describe("the owned-notice registry is one array, walked once", () => {
	it("runs every registered hider, in creation order, and survives being walked twice", () => {
		const before = ownedNoticeHiders.length;
		const order: string[] = [];
		ownedNoticeHiders.push(() => order.push("first"));
		ownedNoticeHiders.push(() => order.push("second"));
		try {
			for (const hide of ownedNoticeHiders.slice(before)) hide();
			expect(order).toEqual(["first", "second"]);
			for (const hide of ownedNoticeHiders.slice(before)) hide();
			expect(order).toEqual(["first", "second", "first", "second"]);
		} finally {
			ownedNoticeHiders.length = before;
		}
	});
});

describe("hide-all reaches the quick-pen preset notice, not only the six toggles", () => {
	it("main.ts declares no private hider array of its own any more", () => {
		expect(occurrences(mainCode, "const ownedNoticeHiders")).toBe(0);
		expect(occurrences(mainCode, 'from "./OwnedNotices"')).toBe(1);
	});

	it("the preset factory registers its clear into that same shared array", () => {
		expect(occurrences(hostCode, 'from "../OwnedNotices"')).toBe(1);
		expect(occurrences(hostCode, "ownedNoticeHiders.push(")).toBe(1);
	});

	it("the preset slot's rewrite and its unload hide are the same act, written once", () => {
		expect(occurrences(hostCode, "notice?.messageEl?.isConnected")).toBe(1);
		expect(occurrences(hostCode, "clear();")).toBe(1);
	});

	it("and does not spend one of the six toggle slots to do it", () => {
		expect(occurrences(mainCode, "= ownedNotice();")).toBe(6);
		expect(occurrences(hostCode, "= ownedNotice();")).toBe(0);
	});
});
