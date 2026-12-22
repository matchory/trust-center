export interface FaceShape {
	weight: { min: number; max: number };
	style: 'normal' | 'italic';
}

export const FONT_CONTENT_TYPES = ['font/woff2', 'font/woff', 'font/ttf', 'font/otf'] as const;
export const FONT_FILE_ACCEPT = ['.woff2', '.woff', '.ttf', '.otf', ...FONT_CONTENT_TYPES].join(
	','
);

export const MAX_FONT_BYTES = 1_048_576;
/** A TrueType file is about three times its WOFF2. */
export const MAX_FONT_SOURCE_BYTES = 4 * MAX_FONT_BYTES;

/** Below `BODY_SIZE_LIMIT` (40M as shipped), past which no page can say why it was refused. */
export const MAX_FONT_UPLOAD_BYTES = 30_000_000;

export const fontFilesTooLarge = (files: readonly { size: number }[]) =>
	files.reduce((total, file) => total + file.size, 0) > MAX_FONT_UPLOAD_BYTES;

export const MAX_FONT_FACES = 12;

export function fontFaceKey(face: FaceShape): string {
	const { min, max } = face.weight;
	return `${min === max ? min : `${min}-${max}`}${face.style === 'italic' ? '-italic' : ''}`;
}

export const overlaps = (a: FaceShape, b: FaceShape) =>
	a.style === b.style && a.weight.min <= b.weight.max && b.weight.min <= a.weight.max;

export const coversRegular = (face: FaceShape) =>
	face.style === 'normal' && face.weight.min <= 400 && face.weight.max >= 400;
