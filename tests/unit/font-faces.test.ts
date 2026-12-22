import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fontFilesTooLarge, MAX_FONT_UPLOAD_BYTES } from '../../src/lib/font-faces';

describe('fontFilesTooLarge', () => {
	it('counts the files together, and allows exactly the limit', () => {
		const half = { size: MAX_FONT_UPLOAD_BYTES / 2 };
		expect(fontFilesTooLarge([half, half])).toBe(false);
		expect(fontFilesTooLarge([half, half, { size: 1 }])).toBe(true);
		expect(fontFilesTooLarge([])).toBe(false);
	});

	it.each([
		['Dockerfile', /BODY_SIZE_LIMIT=(\d+)M/],
		['compose.yaml', /BODY_SIZE_LIMIT:-(\d+)M/]
	])('leaves room for the logos under the body limit %s ships with', (file, limit) => {
		// Past `BODY_SIZE_LIMIT` the server refuses the request before the page's
		// own code runs, so the person would read a bare error, not a sentence.
		const [, megabytes] = limit.exec(readFileSync(file, 'utf8'))!;
		expect(MAX_FONT_UPLOAD_BYTES).toBeLessThanOrEqual((Number(megabytes) - 10) * 1024 * 1024);
	});
});
