import { afterEach, describe, expect, it } from 'vitest';
import { CONTROL_STATUSES, DOCUMENT_TIERS, UPDATE_KINDS } from '../../src/lib/content-types';
import { getLocale, overwriteGetLocale } from '../../src/lib/paraglide/runtime.js';
import { controlStatusLabel, tierLabel, updateKindLabel } from '../../src/lib/portal/words';

// The unit suite runs outside `hooks.server.ts`'s AsyncLocalStorage, so the
// locale is pinned per case; restoring the original keeps it from leaking.
const originalGetLocale = getLocale;

afterEach(() => {
	overwriteGetLocale(originalGetLocale);
});

const SHOWN = CONTROL_STATUSES.filter((status) => status !== 'not_applicable');

describe.each(['en', 'de'] as const)('the portal vocabulary in %s', (locale) => {
	it('names every tier, shown control status and update kind', () => {
		overwriteGetLocale(() => locale);

		const labels = [
			...DOCUMENT_TIERS.flatMap((tier) => [tierLabel(tier, 'list'), tierLabel(tier, 'request')]),
			...SHOWN.map((status) => controlStatusLabel(status)),
			...UPDATE_KINDS.map((kind) => updateKindLabel(kind))
		];

		for (const label of labels) {
			expect(label.trim()).not.toBe('');
		}
	});
});

describe('the English words', () => {
	it('are the portal’s words for tiers and statuses', () => {
		overwriteGetLocale(() => 'en');

		expect(DOCUMENT_TIERS.map((tier) => tierLabel(tier, 'list'))).toEqual([
			'Public',
			'On request',
			'NDA required'
		]);
		expect(DOCUMENT_TIERS.map((tier) => tierLabel(tier, 'request'))).toEqual([
			'Public',
			'On request',
			'NDA required'
		]);
		expect(SHOWN.map((status) => controlStatusLabel(status))).toEqual([
			'In place',
			'In progress',
			'Planned'
		]);
	});
});

describe('the German words', () => {
	it('are the portal’s words for tiers and statuses', () => {
		overwriteGetLocale(() => 'de');

		expect(DOCUMENT_TIERS.map((tier) => tierLabel(tier, 'list'))).toEqual([
			'Öffentlich',
			'Auf Anfrage',
			'NDA erforderlich'
		]);
		expect(DOCUMENT_TIERS.map((tier) => tierLabel(tier, 'request'))).toEqual([
			'Öffentlich',
			'Auf Anfrage',
			'NDA erforderlich'
		]);
		expect(SHOWN.map((status) => controlStatusLabel(status))).toEqual([
			'Umgesetzt',
			'In Umsetzung',
			'Geplant'
		]);
		expect(UPDATE_KINDS.map((kind) => updateKindLabel(kind))).toEqual([
			'Dokument',
			'Unterauftragsverarbeiter',
			'Zertifizierung',
			'Sicherheitshinweis'
		]);
	});
});
