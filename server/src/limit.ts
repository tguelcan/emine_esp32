/** Counts tries per key in a fixed time window, in memory. */
export class Limit {
	private seen = new Map<string, { count: number; until: number }>();

	constructor(
		private max: number,
		private windowMs: number,
		private now: () => number = Date.now
	) {}

	allows(key: string): boolean {
		const now = this.now();
		if (this.seen.size > 10_000)
			for (const [k, v] of this.seen) if (v.until <= now) this.seen.delete(k);
		const entry = this.seen.get(key);
		if (!entry || entry.until <= now) {
			this.seen.set(key, { count: 1, until: now + this.windowMs });
			return true;
		}
		entry.count++;
		return entry.count <= this.max;
	}
}
