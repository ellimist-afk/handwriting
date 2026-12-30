export type TraceGuardVerdict = "reproduce" | "record-first" | "proceed";

export function traceGuardVerdict(eventsLength: number, recordingOn: boolean): TraceGuardVerdict {
	if (eventsLength > 0) return "proceed";
	return recordingOn ? "reproduce" : "record-first";
}
