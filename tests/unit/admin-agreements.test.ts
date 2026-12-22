import { describe, expect, it } from 'vitest';
import { importNotices, versionToCopy } from '../../src/lib/admin/agreements';
import { docxToMarkdown } from '../../src/lib/server/nda/import/docx';
import { docxWith } from '../helpers/docx';

describe('what an import says about the text it changed', () => {
	const STRUCK =
		'Durchgestrichene Wörter wurden als normaler Text übernommen. Prüfen Sie sie vor dem Speichern.';
	const removed = (elements: string) =>
		`Beim Import entfernt, weil Vereinbarungen es nicht darstellen können: ${elements}. Bitte prüfen Sie den Text vor dem Speichern.`;

	it.each([
		[[], []],
		[['delete'], [STRUCK]],
		[
			['delete', 'table', 'tableCell', 'tableRow'],
			[STRUCK, removed('Tabelle')]
		],
		[['image', 'somethingNew'], [removed('Bild und einige Formatierungen')]],
		[['somethingNew'], [removed('einige Formatierungen')]]
	])('%j', (dropped, notices) => {
		expect(importNotices(dropped, 'de')).toEqual(notices);
	});

	it('names struck-out words of a Word file, which stay in the text', async () => {
		const { markdown, dropped } = await docxToMarkdown(
			docxWith([{ text: 'Fünf Jahre.', strike: true }])
		);
		expect(markdown).toContain('Fünf Jahre.');
		expect(importNotices(dropped, 'de')).toEqual([STRUCK]);
	});
});

describe('the version a new one starts from', () => {
	const version = (number: number, published: number | null, retired = false) => ({
		version: number,
		effectiveFrom: published === null ? null : new Date(published),
		retiredAt: retired ? new Date() : null
	});

	it('is the one in force, else the published one latest in force, else none', () => {
		const versions = [version(4, null), version(3, 10), version(2, 20), version(1, 30, true)];
		expect(versionToCopy(versions, 3)?.version).toBe(3);
		expect(versionToCopy(versions, null)?.version).toBe(2);
		expect(versionToCopy([version(2, null), version(1, 30, true)], null)).toBeNull();
	});
});
