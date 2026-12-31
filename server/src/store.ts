import { Database } from 'bun:sqlite';
import type { Card } from './card.ts';
import type { Screen } from './render.ts';

export interface Device extends Screen {
	id: string;
	/** Name of the app that claimed the device, null while it waits for its code to be entered. */
	app: string | null;
	code: string | null;
}

/** What someone did on the device, waiting for the app to pick it up. */
export interface Input {
	seq: number;
	device: string;
	card: string | null;
	/** `choice`, `menu` or `exit`. */
	kind: 'choice' | 'menu' | 'exit';
	choice?: string;
	at: string;
}

export const CODE_MINUTES = 10;
/** For a device this server knows nothing about any more. So far there is only this one. */
const USUAL_SCREEN: Screen = { width: 250, height: 122 };
const TOKEN = /^[\w-]{43}$/;
const MAX_WAITING = 1000;
const MAX_INPUTS = 1000;

const hash = (token: string) => new Bun.CryptoHasher('sha256').update(token).digest('hex');
const random = (bytes: number) =>
	Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url');

function randomCode(): string {
	const limit = 4_294_000_000;
	let n = limit;
	while (n >= limit) n = crypto.getRandomValues(new Uint32Array(1))[0] ?? limit;
	return String(n % 1_000_000).padStart(6, '0');
}

/**
 * Devices and their hashed keys live in SQLite. Cards and inputs live in memory only: what a
 * card says is never written to disk, and after a restart the app simply sends it again.
 */
export class Store {
	private db: Database;
	private cards = new Map<string, Card>();
	private inputs = new Map<string, Input[]>();
	private waiting = new Map<string, Set<() => void>>();
	private seq = Date.now();
	/** Changes with every start, so an app notices that its cards are gone. */
	readonly run = random(6);

	constructor(
		path: string,
		private now: () => number = Date.now
	) {
		this.db = new Database(path, { create: true, strict: true });
		this.db.run('PRAGMA journal_mode = WAL');
		this.db.run(`CREATE TABLE IF NOT EXISTS device (
			id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, width INTEGER NOT NULL, height INTEGER NOT NULL,
			app TEXT, code TEXT UNIQUE, expires INTEGER) STRICT`);
	}

	ready(): boolean {
		return this.db.query('SELECT 1').get() !== null;
	}

	/** Null when too many devices wait for their code at the same time. */
	register(screen: Screen, token = random(32)): { id: string; token: string; code: string } | null {
		this.db.query('DELETE FROM device WHERE app IS NULL AND expires <= ?').run(this.now());
		const waiting = this.db
			.query<{ n: number }, []>('SELECT count(*) AS n FROM device WHERE app IS NULL')
			.get();
		if ((waiting?.n ?? 0) >= MAX_WAITING) return null;
		const id = random(9);
		let code = randomCode();
		while (this.db.query('SELECT 1 FROM device WHERE code = ?').get(code)) code = randomCode();
		this.db
			.query(
				'INSERT INTO device (id, token, width, height, code, expires) VALUES (?, ?, ?, ?, ?, ?)'
			)
			.run(id, hash(token), screen.width, screen.height, code, this.now() + CODE_MINUTES * 60_000);
		return { id, token, code };
	}

	/**
	 * A device whose code ran out or whose app let it go keeps its key and waits with a fresh code, as a new
	 * device. That way it never gets stuck, not even when the server has lost its data.
	 */
	renew(token: string): boolean {
		if (!TOKEN.test(token)) return false;
		const screen = this.db
			.query<Screen, [string]>('SELECT width, height FROM device WHERE token = ?')
			.get(hash(token));
		return this.register(screen ?? USUAL_SCREEN, token) !== null;
	}

	byToken(token: string): Device | null {
		return this.db
			.query<Device, [string, number]>(
				`SELECT id, app, code, width, height FROM device
				 WHERE token = ? AND (app IS NOT NULL OR expires > ?)`
			)
			.get(hash(token), this.now());
	}

	claim(code: string, app: string): Device | null {
		return this.db
			.query<Device, [string, string, number]>(
				`UPDATE device SET app = ?, code = NULL, expires = NULL
				 WHERE code = ? AND app IS NULL AND expires > ? RETURNING id, app, code, width, height`
			)
			.get(app, code, this.now());
	}

	owned(id: string, app: string): Device | null {
		return this.db
			.query<Device, [string, string]>(
				'SELECT id, app, code, width, height FROM device WHERE id = ? AND app = ?'
			)
			.get(id, app);
	}

	remove(id: string): void {
		this.db.query('UPDATE device SET app = NULL, expires = 0 WHERE id = ?').run(id);
		this.cards.delete(id);
	}

	card(id: string): Card | undefined {
		return this.cards.get(id);
	}

	show(id: string, card: Card): void {
		this.cards.set(id, card);
		this.wake(`device ${id}`);
	}

	clear(id: string): void {
		this.cards.delete(id);
	}

	addInput({ id, app }: Device, input: Omit<Input, 'seq' | 'device' | 'at'>): void {
		if (!app) return;
		const at = new Date(this.now()).toISOString();
		const entry = { ...input, seq: ++this.seq, device: id, at };
		this.inputs.set(app, [...(this.inputs.get(app) ?? []), entry].slice(-MAX_INPUTS));
		this.wake(`app ${app}`);
	}

	/** Everything on the app's devices after `seq`. Older entries count as received and are dropped. */
	inputsAfter(app: string, seq: number): Input[] {
		const rest = (this.inputs.get(app) ?? []).filter((input) => input.seq > seq);
		this.inputs.set(app, rest);
		return rest;
	}

	private wake(key: string): void {
		for (const done of this.waiting.get(key) ?? []) done();
	}

	nextCard(id: string, ms: number, signal?: AbortSignal): Promise<void> {
		return this.next(`device ${id}`, ms, signal);
	}

	nextInput(app: string, ms: number, signal?: AbortSignal): Promise<void> {
		return this.next(`app ${app}`, ms, signal);
	}

	/** Resolves with the next press for an app, with the next card for a device, or after `ms`. */
	private next(key: string, ms: number, signal?: AbortSignal): Promise<void> {
		return new Promise((resolve) => {
			const waiting = this.waiting.get(key) ?? new Set();
			this.waiting.set(key, waiting);
			const done = () => {
				clearTimeout(timer);
				waiting.delete(done);
				if (!waiting.size) this.waiting.delete(key);
				signal?.removeEventListener('abort', done);
				resolve();
			};
			const timer = setTimeout(done, ms);
			waiting.add(done);
			signal?.addEventListener('abort', done);
		});
	}

	close(): void {
		this.db.close();
	}
}
