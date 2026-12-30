export function withoutLineAnchor<T>(strokes: T): T {
	if (typeof strokes === "string") return JSON.stringify(withoutLineAnchor(JSON.parse(strokes))) as T;
	return (strokes as readonly Record<string, unknown>[]).map(({ lineAnchor: _line, ...stroke }) => stroke) as T;
}
