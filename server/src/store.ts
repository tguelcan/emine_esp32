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
	card: string | null;
	/** `choice`, `menu` or `exit`. */
	kind: 'choice' | 'menu' | 'exit';
	choice?: string;
	at: string;
}

export const CODE_MINUTES = 10;
const MAX_WAITING = 1000;
const MAX_INPUTS = 50;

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
	private seq = Date.now();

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
	register(screen: Screen): { id: string; token: string; code: string } | null {
		this.db.query('DELETE FROM device WHERE app IS NULL AND expires <= ?').run(this.now());
		const waiting = this.db
			.query<{ n: number }, []>('SELECT count(*) AS n FROM device WHERE app IS NULL')
			.get();
		if ((waiting?.n ?? 0) >= MAX_WAITING) return null;
		const id = random(9);
		const token = random(32);
		let code = randomCode();
		while (this.db.query('SELECT 1 FROM device WHERE code = ?').get(code)) code = randomCode();
		this.db
			.query(
				'INSERT INTO device (id, token, width, height, code, expires) VALUES (?, ?, ?, ?, ?, ?)'
			)
			.run(id, hash(token), screen.width, screen.height, code, this.now() + CODE_MINUTES * 60_000);
		return { id, token, code };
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
		this.db.query('DELETE FROM device WHERE id = ?').run(id);
		this.cards.delete(id);
		this.inputs.delete(id);
	}

	card(id: string): Card | undefined {
		return this.cards.get(id);
	}

	show(id: string, card: Card): void {
		this.cards.set(id, card);
	}

	clear(id: string): void {
		this.cards.delete(id);
	}

	addInput(id: string, input: Omit<Input, 'seq' | 'at'>): void {
		const entry = { ...input, seq: ++this.seq, at: new Date(this.now()).toISOString() };
		this.inputs.set(id, [...(this.inputs.get(id) ?? []), entry].slice(-MAX_INPUTS));
	}

	/** Everything after `seq`. Older entries count as received and are dropped. */
	inputsAfter(id: string, seq: number): Input[] {
		const rest = (this.inputs.get(id) ?? []).filter((input) => input.seq > seq);
		this.inputs.set(id, rest);
		return rest;
	}

	close(): void {
		this.db.close();
	}
}
