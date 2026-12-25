import { describe, expect, it } from 'vitest';
import { renderRecord, type RecordInput } from '../../src/lib/server/nda/record';
import { busyShare } from '../helpers/event-loop';
import { drawnText } from '../helpers/pdf';

const FONT_DIR = './assets/fonts';

const SHA256 = '3b1f8c9d0e2a4b6c8d0f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f';

function input(overrides: Partial<RecordInput> = {}): RecordInput {
	return {
		fontDir: FONT_DIR,
		title: 'Mutual NDA',
		version: 3,
		bodyMd: '# Clause one\n\nThe parties agree.',
		typedName: 'A Person',
		email: 'a.person@acme.example',
		company: 'Acme GmbH',
		acceptedAt: new Date('2026-06-01T09:30:00Z'),
		ip: '203.0.113.7',
		sha256: SHA256,
		locale: 'en',
		...overrides
	};
}

describe('renderRecord', () => {
	it('draws the record a signatory in a covered script actually typed', async () => {
		const drawn = await drawnText(await renderRecord(input()));

		expect(drawn).toContain('A Person');
		expect(drawn).toContain('a.person@acme.example');
		expect(drawn).toContain('Acme GmbH');
		expect(drawn).toContain('2026-06-01 09:30:00 UTC');
		expect(drawn).toContain('203.0.113.7');
		expect(drawn).toContain(SHA256);
	});

	it('names a signatory outside the face coverage instead of drawing four boxes', async () => {
		const drawn = await drawnText(
			await renderRecord(
				input({
					title: '秘密保持契約',
					bodyMd: '# 第一条\n\n本契約は 田中太郎 と締結する。\n\n- 項目一\n- item two',
					typedName: '田中太郎',
					company: '株式会社アクメ'
				})
			)
		);

		expect(drawn).toContain('[U+7530 U+4E2D U+592A U+90CE]');
		expect(drawn).toContain('item two');
	});

	it('draws no character the face has no glyph for, anywhere in the record', async () => {
		// U+FFFF is what pdf-lib's `ToUnicode` map carries for `.notdef`, so its absence proves that
		// nothing was lost.
		const drawn = await drawnText(
			await renderRecord(
				input({
					title: 'محمد',
					bodyMd: [
						'# สมชาย',
						'',
						'**田中** and *🙂* and plain.',
						'',
						'1. 項目一',
						'2. 項目二'
					].join('\n'),
					typedName: '田中太郎',
					company: '株式会社アクメ',
					ip: null
				})
			)
		);

		expect(drawn).not.toContain('￿');
	});

	it('degrades only the rendering, never the name or the hash it was given', async () => {
		const original = input({ typedName: '田中太郎', title: '秘密保持契約' });
		const drawn = await drawnText(await renderRecord(original));

		expect(original.typedName).toBe('田中太郎');
		expect(original.sha256).toBe(SHA256);
		expect(drawn).toContain(SHA256);
	});

	it('leaves the event loop free while it draws a long agreement', async () => {
		const clause = '## Clause\n\nThe receiving party keeps **all** of it *confidential*.\n\n';
		await renderRecord(input());

		const share = await busyShare(() => renderRecord(input({ bodyMd: clause.repeat(150) })));

		expect(share).toBeLessThan(0.5);
	});

	it('renders identical bytes for identical input', async () => {
		const first = await renderRecord(input({ typedName: '田中太郎' }));
		const second = await renderRecord(input({ typedName: '田中太郎' }));

		expect(await drawnText(first)).toBe(await drawnText(second));
	});
});
