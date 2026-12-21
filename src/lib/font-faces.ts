/**
 * The operator typeface's faces, as the server stores them and the settings
 * page lists them. Shared, because both name a face the same way: the key is
 * the face's address under `/api/branding/font/` and the value of its remove
 * button.
 */

export interface FaceShape {
	/** Equal ends for a static face; a variable face's `wght` range otherwise. */
	weight: { min: number; max: number };
	style: 'normal' | 'italic';
}

/** The font files the portal serves, by their sniffed type. */
export const FONT_CONTENT_TYPES = ['font/woff2', 'font/woff', 'font/ttf', 'font/otf'] as const;
export const FONT_FILE_ACCEPT = ['.woff2', '.woff', '.ttf', '.otf', ...FONT_CONTENT_TYPES].join(
	','
);

/** Uploaded and downloaded alike; a face's weight is drawn from the nearest one there is. */
export const MAX_FONT_FACES = 12;

/**
 * `400`, `100-900`, `700-italic`: built from numbers, so it is safe in a URL
 * and a CSS `url()`, and unique within a typeface because faces of one style
 * never overlap.
 */
export function fontFaceKey(face: FaceShape): string {
	const { min, max } = face.weight;
	return `${min === max ? min : `${min}-${max}`}${face.style === 'italic' ? '-italic' : ''}`;
}

export const isVariable = (face: FaceShape) => face.weight.min !== face.weight.max;

/** Two faces a browser could not choose between: one style, and a weight both cover. */
export const overlaps = (a: FaceShape, b: FaceShape) =>
	a.style === b.style && a.weight.min <= b.weight.max && b.weight.min <= a.weight.max;

/**
 * Whether a face covers the portal's body text, which is set at 400 upright.
 * Without one the other faces would only ever draw headings beside a body in
 * the product's own face, so no face is declared at all (`fontFaceCss`) and a
 * save that would leave the typeface without one is refused.
 */
export const coversRegular = (face: FaceShape) =>
	face.style === 'normal' && face.weight.min <= 400 && face.weight.max >= 400;
