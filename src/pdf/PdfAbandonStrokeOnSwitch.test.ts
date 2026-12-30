import { describe, expect, it } from "vitest";

import { PdfInkController } from "./PdfInkController";

interface RouterStub {
	calls: number;
	sawGesture: Array<{ erasing: boolean; builder: boolean }>;
	abandonActiveStroke(): boolean;
}

interface ToolsStub {
	inking: boolean[];
	refreshes: number;
	setInking(on: boolean): void;
	refresh(): void;
	closeInkSliders(): void;
}

type Private = {
	router: unknown;
	tools: unknown;
	erasing: boolean;
	builder: unknown;
};

function routerStub(returns: boolean): RouterStub {
	const stub: RouterStub = {
		calls: 0,
		sawGesture: [],
		abandonActiveStroke: () => returns,
	};
	return stub;
}

function toolsStub(): ToolsStub {
	const stub: ToolsStub = {
		inking: [],
		refreshes: 0,
		setInking: (on: boolean) => void stub.inking.push(on),
		refresh: () => void stub.refreshes++,
		closeInkSliders: () => {},
	};
	return stub;
}

function makeController() {
	const win = {
		devicePixelRatio: 1,
		clearTimeout: () => {},
		setTimeout: () => 0,
		requestAnimationFrame: () => 0,
	};
	const controller = new PdfInkController(
		{ querySelector: () => null } as unknown as HTMLElement,
		win as unknown as Window,
		() => [],
		() => "doc-1",
		() => []
	);
	return { controller, priv: controller as unknown as Private };
}

const flushMicrotasks = () => new Promise<void>((r) => queueMicrotask(() => r()));

describe("PdfInkController.forgetHistory abandons a stroke the switch stranded", () => {
	it("asks the router exactly once", () => {
		const { controller, priv } = makeController();
		const router = routerStub(false);
		let calls = 0;
		router.abandonActiveStroke = () => {
			calls++;
			return false;
		};
		priv.router = router;

		controller.forgetHistory();

		expect(calls).toBe(1);
	});

	it("stands the strip chrome down when a live stroke was really torn down", async () => {
		const { controller, priv } = makeController();
		priv.router = routerStub(true);
		const tools = toolsStub();
		priv.tools = tools;

		controller.forgetHistory();
		await flushMicrotasks();

		expect(tools.inking).toEqual([false]);
		expect(tools.refreshes).toBe(1);
	});

	it("is a byte-for-byte no-op on the strip when nothing was live", async () => {
		const { controller, priv } = makeController();
		priv.router = routerStub(false);
		const tools = toolsStub();
		priv.tools = tools;

		controller.forgetHistory();
		await flushMicrotasks();

		expect(tools.inking).toEqual([]);
		expect(tools.refreshes).toBe(0);
	});

	it("abandons BEFORE the gesture state is reset, so the stroke is still describable", () => {
		const { controller, priv } = makeController();
		const router = routerStub(true);
		router.abandonActiveStroke = () => {
			router.calls++;
			router.sawGesture.push({ erasing: priv.erasing, builder: priv.builder !== null });
			return true;
		};
		priv.router = router;
		priv.tools = toolsStub();
		priv.erasing = true;
		priv.builder = {};

		controller.forgetHistory();

		expect(router.sawGesture).toEqual([{ erasing: true, builder: true }]);
		expect(priv.erasing).toBe(false);
		expect(priv.builder).toBe(null);
	});

	it("survives a switch with no router bound at all", async () => {
		const { controller, priv } = makeController();
		priv.router = null;
		const tools = toolsStub();
		priv.tools = tools;

		expect(() => controller.forgetHistory()).not.toThrow();
		await flushMicrotasks();

		expect(tools.inking).toEqual([]);
		expect(tools.refreshes).toBe(0);
	});
});
