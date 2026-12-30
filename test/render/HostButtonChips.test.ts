import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { hostFixture, hostVars, launch, openStrip } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const HOST_BUTTON_CSS = hostFixture("obsidian-button-rules.css");

const HOST_INPUT_HEIGHTS = [30, 44] as const;

interface ChipProbe {
	pop: number;
	chips: number[];
	display: string[];
}

const chipsAt = async (inputHeight: number | null): Promise<ChipProbe> => {
	const h = await openStrip(
		browser,
		inputHeight === null
			? {}
			: {
					hostCss: [
						HOST_BUTTON_CSS,
						hostVars({
							"--input-height": `${inputHeight}px`,
							"--input-font-weight": "400",
							"--font-ui-small": "13px",
							"--button-radius": "5px",
							"--size-4-1": "4px",
							"--size-4-3": "12px",
						}),
					],
				}
	);
	try {
		await h.pop({ tool: "eraser", presets: 0 });
		return await h.page.evaluate(() => {
			const pop = document.querySelector<HTMLElement>(".handwriting-slider-pop");
			if (!pop) throw new Error("no pop");
			const chips = Array.from(pop.querySelectorAll<HTMLElement>(".handwriting-mode-chip"));
			if (chips.length < 2) throw new Error(`expected two chips, found ${chips.length}`);
			return {
				pop: pop.getBoundingClientRect().height,
				chips: chips.map((c) => c.getBoundingClientRect().height),
				display: chips.map((c) => getComputedStyle(c).display),
			};
		});
	} finally {
		await h.close();
	}
};

const DESKTOP_CHIP_AT_LEAST = 30;

describe("the eraser pop's chips keep their own height under the host's button rule", () => {
	it("is the same chip with --input-height at either of the host's values as without the host", async () => {
		const plain = await chipsAt(null);
		const hosts: ChipProbe[] = [];
		for (const h of HOST_INPUT_HEIGHTS) hosts.push(await chipsAt(h));

		expect(plain.display.every((d) => d === "block"), "the plain chip is not a block").toBe(true);
		hosts.forEach((host, k) => {
			expect(
				host.display.every((d) => d === "flex"),
				`the host's button rule did not reach the chip at --input-height: ${HOST_INPUT_HEIGHTS[k]}px`
			).toBe(true);
		});

		expect(new Set<number>(HOST_INPUT_HEIGHTS).size).toBe(HOST_INPUT_HEIGHTS.length);

		// eslint-disable-next-line no-console
		console.log(
			`chips plain ${plain.chips.map((c) => c.toFixed(2)).join(", ")} (pop ${plain.pop.toFixed(2)}); ${hosts
				.map(
					(host, k) =>
						`with --input-height ${HOST_INPUT_HEIGHTS[k]}px: ${host.chips
							.map((c) => c.toFixed(2))
							.join(", ")} (pop ${host.pop.toFixed(2)})`
				)
				.join("; ")}`
		);

		for (const c of plain.chips) {
			expect(c, "the chip is the small one again").toBeGreaterThanOrEqual(DESKTOP_CHIP_AT_LEAST);
		}

		hosts.forEach((host, k) => {
			const inputHeight = HOST_INPUT_HEIGHTS[k];
			host.chips.forEach((c, i) => {
				expect(
					c,
					`chip ${i} is ${c.toFixed(2)}px tall under --input-height: ${inputHeight}px, ${plain.chips[
						i
					]?.toFixed(2)}px without the host`
				).toBeCloseTo(plain.chips[i] ?? NaN, 1);
			});
			expect(
				host.pop,
				`the pop's height moved with the host's button rule at --input-height: ${inputHeight}px`
			).toBeCloseTo(plain.pop, 1);
		});
		const [at30, at44] = hosts;
		at30?.chips.forEach((c, i) => {
			expect(c, `chip ${i} differs between the host's two values`).toBeCloseTo(at44?.chips[i] ?? NaN, 1);
		});
	});
});
