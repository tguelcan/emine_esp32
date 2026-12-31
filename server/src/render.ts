import { join } from 'node:path';
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import type { Card } from './card.ts';

const FONTS = join(import.meta.dir, '../fonts');
GlobalFonts.registerFromPath(join(FONTS, 'Inter-Medium.ttf'), 'Paper');
GlobalFonts.registerFromPath(join(FONTS, 'Inter-SemiBold.ttf'), 'PaperBold');

export interface Screen {
	width: number;
	height: number;
}

/** Everything darker than this becomes a black dot. */
const THRESHOLD = 170;
const SMALL = 13;
const LABEL = 11;
/** Space kept free at the right edge. */
const EDGE = 5;
/** The button labels stand in the right corners. Text beside them stops this far before the label. */
const LABEL_GAP = 7;
const LABEL_ZONE = 21;
const IMAGE = 83;
/** One dot per page at the right edge, next to the dial. */
const PAGE_DOT = { radius: 2.5, step: 10, zone: 12 };

type Weight = 'Paper' | 'PaperBold';

interface Block {
	height: number;
	draw: (y: number) => void;
}

function shorten(ctx: SKRSContext2D, value: string, width: number): string {
	if (ctx.measureText(value).width <= width) return value;
	let cut = [...value];
	while (cut.length && ctx.measureText(`${cut.join('').trimEnd()}…`).width > width)
		cut = cut.slice(0, -1);
	return `${cut.join('').trimEnd()}…`;
}

function wrap(ctx: SKRSContext2D, value: string, width: number, max: number): string[] {
	const lines: string[] = [];
	let words = value.split(' ');
	while (words.length) {
		if (lines.length === max - 1) return [...lines, shorten(ctx, words.join(' '), width)];
		let count = 1;
		while (
			count < words.length &&
			ctx.measureText(words.slice(0, count + 1).join(' ')).width <= width
		)
			count++;
		lines.push(shorten(ctx, words.slice(0, count).join(' '), width));
		words = words.slice(count);
	}
	return lines;
}

function font(ctx: SKRSContext2D, size: number, weight: Weight): void {
	ctx.font = `${size}px ${weight}`;
}

function textBlock(
	ctx: SKRSContext2D,
	lines: string[],
	x: number,
	size: number,
	weight: Weight
): Block {
	const step = Math.round(size * 1.25);
	return {
		height: step * lines.length,
		draw: (y) => {
			font(ctx, size, weight);
			ctx.fillStyle = '#000';
			lines.forEach((line, i) => {
				ctx.fillText(line, x, y + step * i + Math.round(size * 0.97));
			});
		}
	};
}

/** The largest size that keeps the headline on one line, otherwise two smaller lines. */
function headline(ctx: SKRSContext2D, value: string, x: number, width: number): Block {
	for (const size of [22, 20, 18, 16, 14]) {
		font(ctx, size, 'PaperBold');
		if (ctx.measureText(value).width <= width) return textBlock(ctx, [value], x, size, 'PaperBold');
	}
	// Two lines of similar length, so that no single word is left on the second one.
	let lines = wrap(ctx, value, width, 2);
	for (let narrow = width - 4; lines.join(' ') === value; narrow -= 4) {
		const next = wrap(ctx, value, narrow, 2);
		if (next.join(' ') !== value) break;
		lines = next;
	}
	return textBlock(ctx, lines, x, 14, 'PaperBold');
}

function buttons(ctx: SKRSContext2D, card: Card, focus: number, x: number, width: number) {
	font(ctx, 12, 'PaperBold');
	const gap = 5;
	const sizes = card.choices.map((c) => Math.ceil(ctx.measureText(c.label).width) + 20);
	if (sizes.reduce((sum, w) => sum + w, gap * (sizes.length - 1)) > width) return undefined;
	const above = 4;
	const block: Block = {
		height: 24 + above,
		draw: (top) => {
			const y = top + above;
			font(ctx, 12, 'PaperBold');
			let left = x;
			card.choices.forEach((choice, i) => {
				const w = sizes[i] ?? 0;
				ctx.beginPath();
				ctx.roundRect(left + 0.5, y + 0.5, w - 1, 23, 11.5);
				ctx.fillStyle = '#000';
				if (i === focus) ctx.fill();
				else ctx.stroke();
				ctx.fillStyle = i === focus ? '#fff' : '#000';
				ctx.fillText(choice.label, left + 10, y + 16);
				left += w + gap;
			});
		}
	};
	return block;
}

function rows(ctx: SKRSContext2D, card: Card, focus: number, x: number, width: number): Block {
	const height = 24;
	return {
		height: height * card.choices.length,
		draw: (y) => {
			card.choices.forEach((choice, i) => {
				const top = y + i * height;
				font(ctx, SMALL, i === focus ? 'PaperBold' : 'Paper');
				if (i === focus) {
					ctx.fillStyle = '#000';
					ctx.beginPath();
					ctx.roundRect(x - 8, top, width + 8, height - 1, 4);
					ctx.fill();
				}
				ctx.fillStyle = i === focus ? '#fff' : '#000';
				ctx.fillText(shorten(ctx, choice.label, width - 8), x, top + 16);
			});
		}
	};
}

function bar(ctx: SKRSContext2D, progress: number, x: number, width: number): Block {
	return {
		height: 9,
		draw: (y) => {
			ctx.beginPath();
			ctx.roundRect(x + 0.5, y + 0.5, width - 1, 8, 4);
			ctx.stroke();
			ctx.save();
			ctx.clip();
			ctx.fillStyle = '#000';
			ctx.fillRect(x, y, Math.round(width * progress), 9);
			ctx.restore();
		}
	};
}

interface Placed {
	block: Block;
	y: number;
}

/** The parts of a card from top to bottom, each still open in its width. */
function parts(ctx: SKRSContext2D, card: Card, focus: number, x: number) {
	const small = (value: string) => (width: number) => {
		font(ctx, SMALL, 'Paper');
		return textBlock(ctx, [shorten(ctx, value, width)], x, SMALL, 'Paper');
	};
	const out: ((width: number) => Block)[] = [];
	const { eyebrow, headline: title, progress } = card;
	if (eyebrow) out.push(small(eyebrow));
	if (title) out.push((width) => headline(ctx, title, x, width));
	out.push(...card.lines.map(small));
	if (progress !== undefined) out.push((width) => bar(ctx, progress, x, width));
	if (card.choices.length)
		out.push((width) => buttons(ctx, card, focus, x, width) ?? rows(ctx, card, focus, x, width));
	return out;
}

/**
 * Centres the parts. Each one uses the full width unless it ends up beside a button label; narrowing
 * a part can move the others, so this repeats until nothing changes.
 */
function layout(ctx: SKRSContext2D, card: Card, screen: Screen, focus: number, x: number) {
	const room = (label: string | undefined) => {
		font(ctx, LABEL, 'Paper');
		const taken = label ? Math.ceil(ctx.measureText(label).width) + LABEL_GAP : 0;
		return screen.width - EDGE - Math.max(taken, card.pages.length ? PAGE_DOT.zone : 0) - x;
	};
	const [full, besideMenu, besideExit] = [room(undefined), room(card.menu), room(card.exit)];
	const makers = parts(ctx, card, focus, x);
	const widths = makers.map(() => full);
	for (;;) {
		const blocks = makers.map((make, i) => make(widths[i] ?? full));
		const content = blocks.reduce((sum, block) => sum + block.height, 0);
		const free = screen.height - content;
		const gap = Math.max(0, Math.min(4, Math.floor(free / (blocks.length + 1))));
		let y = Math.max(0, Math.round((free - gap * (blocks.length - 1)) / 2));
		let changed = false;
		const placed: Placed[] = blocks.map((block, i) => {
			const top = y;
			y += block.height + gap;
			const width = Math.min(
				widths[i] ?? full,
				top < LABEL_ZONE ? besideMenu : full,
				top + block.height > screen.height - LABEL_ZONE ? besideExit : full
			);
			if (width !== widths[i]) changed = true;
			widths[i] = width;
			return { block, y: top };
		});
		if (!changed) return { placed, fits: free >= 0 };
	}
}

function pageDots(ctx: SKRSContext2D, count: number, current: number, screen: Screen) {
	const { radius, step } = PAGE_DOT;
	const x = screen.width - EDGE - radius;
	const top = screen.height / 2 - ((count - 1) * step) / 2;
	for (let i = 0; i < count; i++) {
		ctx.beginPath();
		ctx.arc(x, top + i * step, i === current ? radius + 0.5 : radius - 0.5, 0, Math.PI * 2);
		if (i === current) ctx.fill();
		else ctx.stroke();
	}
}

/**
 * Draws one card in shades of grey. The device only ever sees the packed result of `pack`.
 * `focus` is the selected choice or the page.
 */
async function paint(first: Card, screen: Screen, focus: number) {
	const page = focus ? first.pages[focus - 1] : undefined;
	const card: Card = page ? { ...first, progress: undefined, menu: undefined, ...page } : first;
	const canvas = createCanvas(screen.width, screen.height);
	const ctx = canvas.getContext('2d');
	ctx.fillStyle = '#fff';
	ctx.fillRect(0, 0, screen.width, screen.height);
	ctx.strokeStyle = '#000';
	ctx.lineWidth = 1;

	const picture = card.image ? await loadImage(Buffer.from(card.image)) : undefined;
	const scale = picture ? Math.min(IMAGE / picture.width, screen.height / picture.height) : 0;
	const w = picture ? Math.round(picture.width * scale) : 0;
	const plain = 18;

	// Choices must never be cut off: if a card is too full, the image goes first, then the lines.
	let withPicture = Boolean(picture);
	let plan = layout(ctx, card, screen, focus, withPicture ? w + 8 : plain);
	if (!plan.fits && withPicture) {
		withPicture = false;
		plan = layout(ctx, card, screen, focus, plain);
	}
	for (let left = card.lines.length - 1; !plan.fits && left >= 0; left--)
		plan = layout(ctx, { ...card, lines: card.lines.slice(0, left) }, screen, focus, plain);
	if (picture && withPicture) {
		const h = Math.round(picture.height * scale);
		ctx.drawImage(picture, 0, screen.height - h, w, h);
	}
	for (const { block, y } of plan.placed) block.draw(y);
	if (first.pages.length) pageDots(ctx, first.pages.length + 1, focus, screen);

	font(ctx, LABEL, 'Paper');
	ctx.fillStyle = '#000';
	ctx.textAlign = 'right';
	if (card.menu) ctx.fillText(card.menu, screen.width - EDGE, 16);
	if (card.exit) ctx.fillText(card.exit, screen.width - EDGE, screen.height - 9);
	return ctx;
}

/** True for every black dot, row by row. */
async function dots(card: Card, screen: Screen, focus: number): Promise<Uint8Array> {
	const ctx = await paint(card, screen, focus);
	const { data } = ctx.getImageData(0, 0, screen.width, screen.height);
	const out = new Uint8Array(screen.width * screen.height);
	for (let i = 0; i < out.length; i++) {
		const p = i * 4;
		const grey = (data[p] ?? 0) * 0.3 + (data[p + 1] ?? 0) * 0.59 + (data[p + 2] ?? 0) * 0.11;
		out[i] = grey < THRESHOLD ? 1 : 0;
	}
	return out;
}

/**
 * Packs dots the way the panel reads them: the screen lies on its side, so each panel line is one
 * screen column, starting at the left edge. Eight dots per byte, 1 is white.
 */
export function pack(black: Uint8Array, { width, height }: Screen): Uint8Array {
	const stride = Math.ceil(height / 8);
	const out = new Uint8Array(stride * width).fill(0xff);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			if (black[y * width + x]) {
				const at = x * stride + (y >> 3);
				out[at] = (out[at] ?? 0) & ~(0x80 >> (y & 7));
			}
	return out;
}

/** One finished frame per choice or page, so turning the dial needs no network. */
export async function renderFrames(card: Card, screen: Screen): Promise<Uint8Array[]> {
	const count = Math.max(card.choices.length, card.pages.length + 1);
	return Promise.all(
		Array.from({ length: count }, async (_, focus) => pack(await dots(card, screen, focus), screen))
	);
}

/** The same dots as a PNG, for looking at a card without a device. */
export async function renderPng(
	card: Card,
	screen: Screen,
	scale = 2,
	focus = card.focus
): Promise<Buffer> {
	const black = await dots(card, screen, focus);
	const canvas = createCanvas(screen.width * scale, screen.height * scale);
	const ctx = canvas.getContext('2d');
	ctx.fillStyle = '#fff';
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.fillStyle = '#000';
	black.forEach((on, i) => {
		if (on)
			ctx.fillRect((i % screen.width) * scale, Math.floor(i / screen.width) * scale, scale, scale);
	});
	return canvas.toBuffer('image/png');
}
