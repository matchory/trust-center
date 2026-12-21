import { LOGO_CONTENT_TYPES } from '#lib/content-types.ts';

/**
 * Why the settings page refuses a chosen logo before it is sent, or null. The
 * same two rules the server applies (`checkUploadBytes` with the logo's types
 * and the configured upload limit): the type list is the shared constant and
 * the limit arrives in the page's data, so neither is a second copy of a
 * number. The server still decides; this only spares a round trip and a
 * preview of something that would be refused.
 */
export function logoFileProblem(
	file: { type: string; size: number },
	maxBytes: number
): 'type' | 'size' | null {
	if (!(LOGO_CONTENT_TYPES as readonly string[]).includes(file.type)) return 'type';
	if (file.size > maxBytes) return 'size';
	return null;
}
