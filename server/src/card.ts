/** A card is one statement on a small screen, sent by an app. */
export interface Choice {
	id: string;
	label: string;
}

/** What one page says. The image of the card stays the same on all of them. */
export interface Page {
	eyebrow?: string;
	headline?: string;
	lines: string[];
	menu?: string;
}

export interface Card {
	id: string;
	/** Small line above the headline. */
	eyebrow?: string;
	headline?: string;
	/** Up to three small lines below the headline. */
	lines: string[];
	/** 0 to 1, drawn as a bar. */
	progress?: number;
	choices: Choice[];
	/** Index of the choice that is selected when the card appears. */
	focus: number;
	/** What the two side buttons do, written next to them. */
	menu?: string;
	exit?: string;
	/** PNG for the left side, drawn in black and white. */
	image?: Uint8Array;
	/** Further pages, reached with the dial. Only for cards without choices. */
	pages: Page[];
}

export class InvalidCard extends Error {}

const MAX_IMAGE_BYTES = 64 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_IMAGE_SIDE = 1024;

type Fields = Record<string, unknown>;

function fields(value: unknown, name: string): Fields {
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new InvalidCard(`${name} must be an object`);
	return value as Fields;
}

function text(value: unknown, name: string, max: number): string {
	if (typeof value !== 'string') throw new InvalidCard(`${name} must be text`);
	const clean = value.replace(/\s+/g, ' ').trim();
	if (!clean) throw new InvalidCard(`${name} must not be empty`);
	if (clean.length > max) throw new InvalidCard(`${name} is longer than ${max} characters`);
	return clean;
}

function optionalText(value: unknown, name: string, max: number): string | undefined {
	return value === undefined ? undefined : text(value, name, max);
}

function list(value: unknown, name: string, max: number): unknown[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new InvalidCard(`${name} must be a list`);
	if (value.length > max) throw new InvalidCard(`${name} has more than ${max} entries`);
	return value;
}

function image(value: unknown): Uint8Array | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'string') throw new InvalidCard('image must be a base64 PNG');
	const bytes = Buffer.from(value, 'base64');
	if (bytes.length > MAX_IMAGE_BYTES) throw new InvalidCard('image is larger than 64 KB');
	if (bytes.length < 24 || PNG_SIGNATURE.some((byte, i) => bytes[i] !== byte))
		throw new InvalidCard('image must be a base64 PNG');
	// The header states the size, so a tiny file cannot unpack into a huge picture.
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	if (!width || !height || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE)
		throw new InvalidCard(`image must be at most ${MAX_IMAGE_SIDE} pixels per side`);
	return bytes;
}

function page(f: Fields, at = ''): Page {
	return {
		eyebrow: optionalText(f.eyebrow, `${at}eyebrow`, 80),
		headline: optionalText(f.headline, `${at}headline`, 120),
		lines: list(f.lines, `${at}lines`, 3).map((line, i) => text(line, `${at}lines[${i}]`, 80)),
		menu: optionalText(f.menu, `${at}menu`, 10)
	};
}

const isEmpty = ({ eyebrow, headline, lines }: Page) => !eyebrow && !headline && !lines.length;

export function parseCard(input: unknown): Card {
	const f = fields(input, 'card');
	const choices = list(f.choices, 'choices', 3).map((entry, i) => {
		const choice = fields(entry, `choices[${i}]`);
		return {
			id: text(choice.id, `choices[${i}].id`, 64),
			label: text(choice.label, `choices[${i}].label`, 60)
		};
	});
	const focus = f.focus ?? 0;
	if (
		!Number.isInteger(focus) ||
		(focus as number) < 0 ||
		(focus as number) >= Math.max(1, choices.length)
	)
		throw new InvalidCard('focus must be the index of a choice');
	const progress = f.progress;
	if (progress !== undefined && !(typeof progress === 'number' && progress >= 0 && progress <= 1))
		throw new InvalidCard('progress must be between 0 and 1');
	// The device keeps three pictures: this card and two more.
	const pages = list(f.pages, 'pages', 2).map((entry, i) => {
		const more = page(fields(entry, `pages[${i}]`), `pages[${i}].`);
		if (isEmpty(more)) throw new InvalidCard(`pages[${i}] has nothing to show`);
		return more;
	});
	if (pages.length && choices.length)
		throw new InvalidCard('a card has either choices or pages, the dial cannot do both');
	const card: Card = {
		id: text(f.id, 'id', 64),
		...page(f),
		progress: progress as number | undefined,
		choices,
		focus: focus as number,
		exit: optionalText(f.exit, 'exit', 10),
		image: image(f.image),
		pages
	};
	if (isEmpty(card) && !card.choices.length) throw new InvalidCard('card has nothing to show');
	return card;
}
