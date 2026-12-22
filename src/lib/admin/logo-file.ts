import { LOGO_CONTENT_TYPES } from '#lib/content-types.ts';

export function logoFileProblem(
	file: { type: string; size: number },
	maxBytes: number
): 'type' | 'size' | null {
	if (!(LOGO_CONTENT_TYPES as readonly string[]).includes(file.type)) return 'type';
	if (file.size > maxBytes) return 'size';
	return null;
}
