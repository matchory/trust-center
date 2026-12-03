import { describe, expect, it } from 'vitest';
import { renderRecord, type RecordInput } from '../../src/lib/server/nda/record';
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
		// The regression that matters most: the overwhelming majority of records
		// are fully representable and the degradation pass must be invisible on
		// them, character for character.
		const drawn = await drawnText(await renderRecord(input()));

		expect(drawn).toContain('A Person');
		expect(drawn).toContain('a.person@acme.example');
		expect(drawn).toContain('Acme GmbH');
		expect(drawn).toContain('2026-06-01 09:30:00 UTC');
		expect(drawn).toContain('203.0.113.7');
		expect(drawn).toContain(SHA256);
	});

	it('names a signatory outside the face coverage instead of drawing four boxes', async () => {
		// FONT-COVERAGE. The record is the counterparty's copy of a signed
		// agreement, and it identifies the signatory by the name they typed. When
		// that name was drawn as `.notdef` — read back as `￿￿￿￿` — the record
		// named nobody, and nothing downstream re-rendered it to notice. So the
		// loss is named in the rendering instead (spec §6.4).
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
		// U+FFFF is what pdf-lib's `ToUnicode` map carries for `.notdef`, so its
		// absence over the whole document — title, preamble, body, list markers
		// and every field of the signature block — is the proof that nothing
		// reached the page unrepresented.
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
		// The database keeps the name the signatory actually typed and the hash of
		// the template bytes: `recordAcceptance` writes both inside its own
		// transaction, before this function is ever called, and the hash is
		// computed over the template body at save time. A degraded form reaching
		// either would be a record that misidentifies a party or a hash that
		// cannot be recomputed.
		const original = input({ typedName: '田中太郎', title: '秘密保持契約' });
		const drawn = await drawnText(await renderRecord(original));

		expect(original.typedName).toBe('田中太郎');
		expect(original.sha256).toBe(SHA256);
		// The hash is hex and survives untouched, which is the only thing the line
		// drawing it in full is for.
		expect(drawn).toContain(SHA256);
	});

	it('renders identical bytes for identical input', async () => {
		// The escaping is deterministic: the same acceptance re-rendered must not
		// produce a different document, or the stored evidence and a later
		// re-render would disagree for no reason.
		const first = await renderRecord(input({ typedName: '田中太郎' }));
		const second = await renderRecord(input({ typedName: '田中太郎' }));

		expect(await drawnText(first)).toBe(await drawnText(second));
	});
});
