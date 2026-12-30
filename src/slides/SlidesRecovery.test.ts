import { describe, expect, it, vi } from "vitest";
import { slideRecovery, type SlideEdit } from "./SlidesRecovery";

function binding() {
	const data = new Map([["handwriting-install-id", "device"]]);
	const app = {
		loadLocalStorage: (key: string) => data.get(key),
		saveLocalStorage: (key: string, value: string) => { data.set(key, value); },
	};
	const open = vi.fn(() => { throw new Error("offline"); });
	const factory = { open } as unknown as IDBFactory;
	return { app, data, factory, open };
}

function empty(): SlideEdit {
	const state = { sections: ["a"], visualSlots: [], retained: [], size: null, loaded: false, ink: [], order: [] };
	return { origin: "copy", sourceId: "old", selected: true, operation: "clear-all", visual: 0, before: state, after: state };
}

describe("device-only Slides custody", () => {
	it("requires the existing vault-specific installation binding", () => {
		const { app, data, factory, open } = binding();
		expect(slideRecovery(app, null, factory)).toBeNull();
		expect(slideRecovery(app, "other", factory)).toBeNull();
		data.clear();
		expect(slideRecovery(app, "device", factory)).toBeNull();
		expect(slideRecovery({ ...app, loadLocalStorage() { throw new Error("unavailable"); } }, "device", factory)).toBeNull();
		expect(open).not.toHaveBeenCalled();
		expect(data.size).toBe(0);
	});
	it("does not acknowledge unavailable storage or a failed open", async () => {
		const { app, data, factory, open } = binding();
		const service = slideRecovery(app, "device", factory)!;
		const recording = service.begin();
		expect(await recording.record(empty())).toBe(false);
		await expect(service.discover()).rejects.toThrow("offline");
		expect(open).toHaveBeenCalledTimes(2);
		expect(data.size).toBe(2);
	});
	it("checks the binding again after capture and before opening", async () => {
		const { app, data, factory, open } = binding();
		const service = slideRecovery(app, "device", factory)!;
		const write = service.begin().record(empty());
		data.set("handwriting-install-id", "another");
		expect(await write).toBe(false);
		await expect(service.discover()).rejects.toThrow("unbound");
		expect(open).not.toHaveBeenCalled();
	});
	it("keeps distinct synchronous intents before any transaction settles", async () => {
		const { app, data, factory } = binding();
		const service = slideRecovery(app, "device", factory)!;
		const first = service.begin(), second = service.begin();
		const a = first.record(empty());
		const marker = [...data.keys()].at(-1)!;
		const token = data.get(marker);
		const b = first.record(empty()), c = second.record(empty());
		expect(data.size).toBe(3);
		expect(data.get(marker)).not.toEqual(token);
		expect(await Promise.all([a, b, c])).toEqual([false, false, false]);
	});
});
