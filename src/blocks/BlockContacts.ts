const contacts = new Map<string, { down: number; after: Array<() => void> }>();

export function beginBlockContact(pageId: string): void {
	const c = contacts.get(pageId);
	if (c) c.down++;
	else contacts.set(pageId, { down: 1, after: [] });
}

export function endBlockContact(pageId: string): void {
	const c = contacts.get(pageId);
	if (!c) return;
	if (--c.down > 0) return;
	contacts.delete(pageId);
	for (const run of c.after) run();
}

export function blockContactDown(pageId: string): boolean {
	return contacts.has(pageId);
}

export function afterBlockContact(pageId: string, run: () => void): void {
	const c = contacts.get(pageId);
	if (c) c.after.push(run);
	else run();
}

export function forgetBlockContacts(): void {
	contacts.clear();
}
