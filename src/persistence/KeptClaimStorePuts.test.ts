// A PDF ink file's claim kept by readPdfClaim, then other claim bytes put at its name by the store's load in the same mtime tick and size.
import { expect, it, vi } from "vitest";
import { FakeAdapter } from "./FakeAdapter";
import { contentStamp, PageStore } from "./PageStore";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";

const ID = "pdf-0a1b2c3d";
const DIR = ".handwriting";
const LIVE = `${DIR}/${ID}.json`;
const TICK = 1000;

function page(claim: string): PageData {
	const p = emptyPage(ID);
	p.surface = "pdf";
	p.pdfPaths = [claim];
	p.strokes = [{
		id: "s1", page: 1, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 0, pressure: 0.5, t: 8 }],
		bbox: { x: 0, y: 0, width: 10, height: 0 },
	}];
	return p;
}

/** The page's bytes as the store writes them back (parsed, then serialized). */
const bytes = (claim: string) => serializePage(parsePage(serializePage(page(claim)), ID).data);

const settle = async (until: () => boolean) => {
	for (let i = 0; i < 500 && !until(); i++) await Promise.resolve();
};

/** A fake disk whose stat answers the tick an mtime falls in, as a 2 s FAT tick does, with the claim Old.pdf read and kept. */
async function keptOld() {
	const fake = new FakeAdapter() as FakeAdapter & { list(folder: string): Promise<{ files: string[]; folders: string[] }> };
	fake.list = async (folder) => ({
		files: [...fake.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")),
		folders: [],
	});
	fake.clock = 10 * TICK;
	const stat = fake.stat.bind(fake);
	fake.stat = async (p: string) => {
		const st = await stat(p);
		return st && st.type !== "folder" ? { ...st, mtime: Math.floor(st.mtime / TICK) * TICK } : st;
	};
	const reads = { count: 0 };
	const read = fake.read.bind(fake);
	fake.read = async (p: string) => (p === LIVE && reads.count++, read(p));
	fake.files.set(LIVE, bytes("Old.pdf"));
	fake.mtimes.set(LIVE, ++fake.clock);
	const store = new PageStore({ vault: { adapter: fake } } as never, DIR);
	expect((await store.readPdfClaim(ID))?.paths, "precondition: the claim read").toEqual(["Old.pdf"]);
	const before = reads.count;
	expect((await store.readPdfClaim(ID))?.paths, "precondition: the kept claim").toEqual(["Old.pdf"]);
	expect(reads.count, "precondition: the second look answered from the kept read").toBe(before);
	const seen = await fake.stat(LIVE);
	return { fake, store, reads, seen: { mtime: seen?.mtime, size: seen?.size } };
}

type Disk = Awaited<ReturnType<typeof keptOld>>["fake"];

/** The four store puts at the live name, each set up to put New.pdf's bytes there at the next load. */
const sites: Array<{ name: string; arrange: (fake: Disk) => void }> = [
	{
		name: "a background flush's carrier promoted over the live file (recoverFlushCarrier)",
		arrange: (fake) => {
			fake.files.set(`${LIVE}.flush`, JSON.stringify({
				flushBase: contentStamp(fake.files.get(LIVE)!), flushInFlight: [], page: JSON.parse(bytes("New.pdf")),
			}));
			fake.mtimes.set(`${LIVE}.flush`, ++fake.clock);
		},
	},
	{
		name: "an interrupted save's .tmp promoted with no live file (tmp promote)",
		arrange: (fake) => {
			fake.files.delete(LIVE);
			fake.mtimes.delete(LIVE);
			fake.files.set(`${LIVE}.tmp`, bytes("New.pdf"));
			fake.mtimes.set(`${LIVE}.tmp`, ++fake.clock);
		},
	},
	{
		name: "the newest trash generation restored with no live file (restoreFirstOf)",
		arrange: (fake) => {
			fake.files.delete(LIVE);
			fake.mtimes.delete(LIVE);
			fake.files.set(`${DIR}/trash/${ID}-1000.json`, bytes("New.pdf"));
			fake.mtimes.set(`${DIR}/trash/${ID}-1000.json`, ++fake.clock);
		},
	},
	{
		name: "an interrupted save's .tmp promoted over a damaged live file (promoteTmpOverDamaged)",
		arrange: (fake) => {
			fake.files.set(LIVE, "{ damaged");
			fake.mtimes.set(LIVE, ++fake.clock);
			fake.files.set(`${LIVE}.tmp`, bytes("New.pdf"));
			fake.mtimes.set(`${LIVE}.tmp`, ++fake.clock);
		},
	},
];

async function samePut(fake: Disk, seen: { mtime?: number; size?: number }) {
	expect(parsePage(fake.files.get(LIVE) ?? "", ID).data.pdfPaths, "precondition: the put landed New.pdf's claim").toEqual(["New.pdf"]);
	const now = await fake.stat(LIVE);
	expect({ mtime: now?.mtime, size: now?.size }, "precondition: the put's file has the kept read's tick and size").toEqual(seen);
}

for (const site of sites) {
	it(`${site.name}: the claim read after the load answers the put's claim, not the one kept before it`, async () => {
		const { fake, store, seen } = await keptOld();
		site.arrange(fake);
		await store.load(ID);
		await samePut(fake, seen);
		expect((await store.readPdfClaim(ID))?.paths, "answered from the claim kept before the put").toEqual(["New.pdf"]);
	});

	it(`${site.name}: a claim read whose stat is asked before the put and answered after it answers the put's claim`, async () => {
		const { fake, store, seen } = await keptOld();
		site.arrange(fake);
		const stat = fake.stat.bind(fake);
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		let asked = false;
		fake.stat = async (p: string) => {
			if (p !== LIVE || asked) return stat(p);
			asked = true;
			await gate;
			return stat(p);
		};
		const look = store.readPdfClaim(ID);
		await settle(() => asked);
		expect(asked, "precondition: the claim read's stat was asked").toBe(true);
		await store.load(ID);
		await samePut(fake, seen);
		release();
		expect((await look)?.paths, "answered from the claim kept before the put").toEqual(["New.pdf"]);
	});

	it(`${site.name}: a claim read after the put has landed and before it has ended answers the put's claim`, async () => {
		const { fake, store, seen } = await keptOld();
		site.arrange(fake);
		const rename = fake.rename.bind(fake);
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		let landed = false;
		fake.rename = async (from: string, to: string) => {
			if (to !== LIVE || landed) return rename(from, to);
			await rename(from, to);
			landed = true;
			await gate;
		};
		const load = store.load(ID);
		await settle(() => landed);
		expect(landed, "precondition: the put landed at the live name").toBe(true);
		await samePut(fake, seen);
		const during = await store.readPdfClaim(ID);
		release();
		await load;
		expect(during?.paths, "answered from the claim kept before the put").toEqual(["New.pdf"]);
	});
}

it("control: after a put has ended, an unchanged file's claim is read at most once and then kept", async () => {
	const { fake, store, reads } = await keptOld();
	sites[0]!.arrange(fake);
	await store.load(ID);
	const answers: (string[] | null | undefined)[] = [];
	const counts: number[] = [];
	const start = reads.count;
	for (let k = 0; k < 3; k++) {
		answers.push((await store.readPdfClaim(ID))?.paths);
		counts.push(reads.count - start);
	}
	expect(answers, "the three looks after the put answer alike").toEqual([answers[0], answers[0], answers[0]]);
	expect(counts, "reads of the file after each look: at most one, then none").toEqual([counts[0], counts[0], counts[0]]);
	expect(counts[0], "the file was read more than once after the put").toBeLessThanOrEqual(1);
});

/** The put held where the ink file's name has no file: just after the live file is moved aside, or before the put lands on an empty name. */
function holdEmptyName(fake: Disk) {
	const rename = fake.rename.bind(fake);
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const put = { held: false, release: () => release() };
	fake.rename = async (from: string, to: string) => {
		if (put.held || (from !== LIVE && to !== LIVE)) return rename(from, to);
		if (from === LIVE) await rename(from, to);
		put.held = true;
		await gate;
		if (to === LIVE) await rename(from, to);
	};
	return put;
}

/** The first stat of the ink file's name: asked at once, it looks when `take` is called and answers when `answer` is called. */
function holdLook(fake: Disk) {
	const stat = fake.stat.bind(fake);
	let take!: () => void;
	let answer!: () => void;
	const taking = new Promise<void>((r) => (take = r));
	const answering = new Promise<void>((r) => (answer = r));
	const look = { asked: false, taken: false, saw: undefined as unknown, take: () => take(), answer: () => answer() };
	fake.stat = async (p: string) => {
		if (p !== LIVE || look.asked) return stat(p);
		look.asked = true;
		await taking;
		const st = await stat(p);
		look.saw = st;
		look.taken = true;
		await answering;
		return st;
	};
	return look;
}

const failedLook = { paths: null, mtime: 0 };

for (const site of sites) {
	it(`${site.name}: a claim read while the put is out and no file is at the ink file's name answers a failed look, not no file`, async () => {
		const { fake, store } = await keptOld();
		site.arrange(fake);
		const put = holdEmptyName(fake);
		const load = store.load(ID);
		await settle(() => put.held);
		expect(put.held, "precondition: the put is out").toBe(true);
		expect(fake.files.has(LIVE), "precondition: no file at the ink file's name").toBe(false);
		const during = await store.readPdfClaim(ID);
		put.release();
		await load;
		expect((await store.readPdfClaim(ID))?.paths, "precondition: after the put the claim read answers the put's claim").toEqual(["New.pdf"]);
		expect(during, "answered no file while the put was out").toEqual(failedLook);
	});

	it(`${site.name}: a claim read that looks at the empty name while the put is out and answers after it ended answers a failed look`, async () => {
		const { fake, store } = await keptOld();
		site.arrange(fake);
		const put = holdEmptyName(fake);
		const load = store.load(ID);
		await settle(() => put.held);
		expect(put.held, "precondition: the put is out").toBe(true);
		const look = holdLook(fake);
		look.take();
		const read = store.readPdfClaim(ID);
		await settle(() => look.taken);
		expect(look.taken && look.saw === null, "precondition: the claim read's look found no file while the put was out").toBe(true);
		put.release();
		await load;
		expect(fake.files.has(LIVE), "precondition: the put has ended with a file at the name").toBe(true);
		look.answer();
		expect(await read, "answered no file from a look made while the put was out").toEqual(failedLook);
	});

	it(`${site.name}: a claim read asked before the put, whose look finds the empty name while the put is out, answers a failed look`, async () => {
		const { fake, store } = await keptOld();
		site.arrange(fake);
		const look = holdLook(fake);
		const read = store.readPdfClaim(ID);
		await settle(() => look.asked);
		expect(look.asked, "precondition: the claim read's stat was asked before the load").toBe(true);
		const put = holdEmptyName(fake);
		const load = store.load(ID);
		await settle(() => put.held);
		expect(put.held, "precondition: the put is out").toBe(true);
		look.take();
		await settle(() => look.taken);
		expect(look.taken && look.saw === null, "precondition: the claim read's look found no file while the put was out").toBe(true);
		put.release();
		await load;
		expect(fake.files.has(LIVE), "precondition: the put has ended with a file at the name").toBe(true);
		look.answer();
		expect(await read, "answered no file from a look made while the put was out").toEqual(failedLook);
	});

	it(`${site.name}: a claim read asked before the put, whose look finds the empty name and answers while the put is still out, answers a failed look`, async () => {
		const { fake, store } = await keptOld();
		site.arrange(fake);
		const look = holdLook(fake);
		const read = store.readPdfClaim(ID);
		await settle(() => look.asked);
		expect(look.asked, "precondition: the claim read's stat was asked before the load").toBe(true);
		const put = holdEmptyName(fake);
		const load = store.load(ID);
		await settle(() => put.held);
		expect(put.held, "precondition: the put is out").toBe(true);
		look.take();
		await settle(() => look.taken);
		expect(look.taken && look.saw === null, "precondition: the claim read's look found no file while the put was out").toBe(true);
		look.answer();
		const answered = await read;
		expect(fake.files.has(LIVE), "precondition: the put is still out, no file at the name, when the claim read answers").toBe(false);
		put.release();
		await load;
		expect(answered, "answered no file from a look made and answered while the put was out").toEqual(failedLook);
	});
}

/** The put held just before it first moves a file to or from the ink file's name: the old bytes are still there. */
function holdBeforeLanding(fake: Disk) {
	const rename = fake.rename.bind(fake);
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const put = { held: false, release: () => release() };
	fake.rename = async (from: string, to: string) => {
		if (put.held || (from !== LIVE && to !== LIVE)) return rename(from, to);
		put.held = true;
		await gate;
		return rename(from, to);
	};
	return put;
}

// Only the carrier site has a claim to read at the ink file's name while its put is out and before it lands.
const carrierSite = sites[0]!;

it(`${carrierSite.name}: a claim read made while the put is out, before its bytes land, is not answered again after the put`, async () => {
	const { fake, store, seen } = await keptOld();
	carrierSite.arrange(fake);
	const put = holdBeforeLanding(fake);
	const load = store.load(ID);
	await settle(() => put.held);
	expect(put.held, "precondition: the put is out").toBe(true);
	expect((await store.readPdfClaim(ID))?.paths, "precondition: the read while the put is out answers the old claim").toEqual(["Old.pdf"]);
	put.release();
	await load;
	await samePut(fake, seen);
	expect((await store.readPdfClaim(ID))?.paths, "answered from the claim read while the put was out").toEqual(["New.pdf"]);
});

it(`${carrierSite.name}: a claim read asked before the put and answered while it is out, before its bytes land, is not answered again after the put`, async () => {
	const { fake, store, seen } = await keptOld();
	carrierSite.arrange(fake);
	const look = holdLook(fake);
	const read = store.readPdfClaim(ID);
	await settle(() => look.asked);
	expect(look.asked, "precondition: the claim read's stat was asked before the load").toBe(true);
	const put = holdBeforeLanding(fake);
	const load = store.load(ID);
	await settle(() => put.held);
	expect(put.held, "precondition: the put is out").toBe(true);
	look.take();
	look.answer();
	expect((await read)?.paths, "precondition: the read answered while the put is out answers the old claim").toEqual(["Old.pdf"]);
	put.release();
	await load;
	await samePut(fake, seen);
	expect((await store.readPdfClaim(ID))?.paths, "answered from the claim read while the put was out").toEqual(["New.pdf"]);
});

/** Holds the store's save just after it moved the ink file aside; `held` settles then. */
function holdSaveAside(fake: Disk) {
	const rename = fake.rename.bind(fake);
	let release!: () => void;
	let reached!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const held = new Promise<void>((r) => (reached = r));
	let taken = false;
	fake.rename = async (from: string, to: string) => {
		await rename(from, to);
		if (from !== LIVE || taken) return;
		taken = true;
		reached();
		await gate;
	};
	return { held, release: () => release() };
}

it("a claim read while the store's own save of the page has the ink file moved aside answers a failed look, not no file", async () => {
	// A slow save slice pauses on window.setTimeout.
	vi.stubGlobal("window", globalThis);
	try {
		const { fake, store } = await keptOld();
		const save = holdSaveAside(fake);
		const saving = store.saveNow(ID, page("New.pdf"));
		await Promise.race([save.held, saving]);
		expect(fake.files.has(LIVE), "precondition: the save moved the ink file aside, no file at its name").toBe(false);
		const during = await store.readPdfClaim(ID);
		save.release();
		await saving;
		expect((await store.readPdfClaim(ID))?.paths, "precondition: after the save the claim read answers the save's claim").toEqual(["New.pdf"]);
		expect(during, "answered no file while the store's own save was out").toEqual(failedLook);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("control: with nothing out and no file at the ink file's name, the claim read answers no file", async () => {
	const { fake, store } = await keptOld();
	fake.files.delete(LIVE);
	fake.mtimes.delete(LIVE);
	expect(await store.readPdfClaim(ID), "a missing file with nothing out").toBeNull();
});
