import { describe, expect, it, vi } from 'vitest';
import { documentLabel } from '../../src/lib/server/ops/content/document-words';

vi.mock('../../src/lib/server/config', () => ({ getConfig: () => ({ defaultLocale: 'en' }) }));

const said = (titles: Record<string, string>) => {
	const label = documentLabel(titles, 'soc-2');
	return { en: label('en'), de: label('de') };
};

describe('a document as a sentence names it', () => {
	it('is its title in the language of the sentence, with its slug', () => {
		expect(said({ en: 'Report', de: 'Bericht' })).toEqual({
			en: '“Report” [soc-2]',
			de: '“Bericht” [soc-2]'
		});
	});

	it('is its slug alone without a title, or with one that shows nothing', () => {
		expect(said({})).toEqual({ en: 'soc-2', de: 'soc-2' });
		expect(said({ en: '\u200e', de: ' ' })).toEqual({ en: 'soc-2', de: 'soc-2' });
	});

	it('keeps a title bounded and inside its quotation marks', () => {
		expect(said({ en: 'A” [other]\nB', de: 'x'.repeat(300) })).toEqual({
			en: '“A" [other] B” [soc-2]',
			de: `“${'x'.repeat(80)}…” [soc-2]`
		});
	});
});
