export function handoffFinishedStroke(ops: {
	store: () => void;
	drawCommitted: () => void;
	clearTransient: () => void;
	publishHistory: () => void;
}): void {
	ops.store();
	ops.drawCommitted();
	ops.clearTransient();
	ops.publishHistory();
}
