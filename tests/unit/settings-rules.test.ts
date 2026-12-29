import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { AnyOperation } from '../../src/lib/server/ops/define';
import { updateAnswerOp } from '../../src/lib/server/ops/content/answers';
import { updateCertificationOp } from '../../src/lib/server/ops/content/certifications';
import { updateControlOp } from '../../src/lib/server/ops/content/controls';
import { updateDocumentOp } from '../../src/lib/server/ops/content/documents';
import { updatePostureOp } from '../../src/lib/server/ops/content/posture';
import { updateSubprocessorOp } from '../../src/lib/server/ops/content/subprocessors';
import { updateUpdateOp } from '../../src/lib/server/ops/content/updates';

type Settings<I> = Omit<I, 'id' | 'expectedUpdatedAt'>;

interface Waiting<I> {
	change: Partial<I>;
	/** What the stored row differs in for this to wait. */
	stored?: object;
	/** Where a second waiting change is the one the refusal names. */
	refusedAs?: Partial<Record<keyof I, keyof I>>;
}

interface Case<I extends z.ZodType> {
	op: Pick<AnyOperation, 'agent' | 'review' | 'describe'>;
	/** A published row, as the input has it. */
	settings: Settings<z.infer<I>>;
	/** What the stored row holds besides or instead. */
	stored?: object;
	changes: Omit<Settings<z.infer<I>>, 'published'>;
	reordered?: Partial<z.infer<I>>;
	waits: Partial<Record<keyof z.infer<I>, Waiting<z.infer<I>>>>;
	reviewed: (keyof z.infer<I>)[];
	sentence: string;
}

function settingsRules<I extends z.ZodType>(name: string, rules: Case<I>) {
	type Input = z.infer<I>;
	const { op, settings, changes, waits, reordered } = rules;
	const fields = Object.keys(changes) as (keyof Input & string)[];
	const waiting = Object.entries(waits) as [keyof Input & string, Waiting<Input>][];
	const asked = (...change: object[]) => Object.assign({ id: 'id' }, settings, ...change) as Input;
	const held = (stored: object = {}) =>
		Object.fromEntries(Object.entries(stored).filter(([field]) => field in settings));
	const row = (stored?: object) =>
		({ ...settings, label: () => '“Item”', readable: true, ...rules.stored, ...stored }) as never;
	const mode = (input: Input, stored?: object) =>
		(op.agent as (input: Input, current: never) => string)(input, row(stored));
	const alone = (field: keyof Input) => ({ [field]: changes[field as keyof typeof changes] });
	const free = fields.filter((field) => mode(asked(alone(field))) === 'allowed');

	describe(name, () => {
		describe.each(waiting)('a change of %s that waits', (field, { change, stored, refusedAs }) => {
			it('waits alone', () => {
				expect(mode(asked(held(stored), reordered ?? {}, change), stored)).toBe('confirm');
			});

			it.each(fields.filter((other) => other !== field))('is refused with %s', (other) => {
				expect(() => mode(asked(held(stored), alone(other), change), stored)).toThrow(
					expect.objectContaining({ code: 'invalid', field: refusedAs?.[other] ?? field })
				);
			});
		});

		it('lets every other setting change at once', () => {
			expect(mode(asked(...free.map(alone)))).toBe('allowed');
		});

		it('under review, holds the settings that are content', () => {
			const holds = (change: object) => op.review!.when(asked(change), row());
			expect(fields.filter((field) => holds(alone(field)))).toEqual(rules.reviewed);
			expect(holds(reordered ?? {})).toBe(false);
		});

		it('names each of them in the sentence', () => {
			expect(op.describe!(asked(...free.map(alone)), row(), 'en')).toBe(rules.sentence);
		});
	});
}

const review = { ownerStaffId: null, reviewIntervalDays: null };
const reviewChanges = { ownerStaffId: 'someone', reviewIntervalDays: 90 };
const unmoved = {
	moved: { gained: [], lost: [] },
	target: { slug: 'there', names: { en: 'There' } }
};
const moved = { moved: { gained: ['de'], lost: [] } };

settingsRules<typeof updateControlOp.input>('controls', {
	op: updateControlOp,
	settings: {
		slug: 'item',
		groupId: 'here',
		status: 'implemented',
		published: true,
		evidence: ['x', 'y'],
		...review
	},
	stored: unmoved,
	changes: {
		slug: 'other',
		groupId: 'there',
		status: 'planned',
		evidence: ['x'],
		...reviewChanges
	},
	reordered: { evidence: ['y', 'x'] },
	waits: {
		published: { change: { published: false } },
		status: { change: { status: 'not_applicable' } },
		groupId: { change: { groupId: 'there' }, stored: moved }
	},
	reviewed: ['slug', 'groupId', 'status', 'evidence'],
	sentence:
		'Change the published control “Item”: web address from “item” to “other”; group changed; status from “implemented” to “planned”; evidence changed; owner changed; review interval in days from none to 90'
});

settingsRules<typeof updateCertificationOp.input>('certifications', {
	op: updateCertificationOp,
	settings: {
		slug: 'item',
		framework: 'ISO 27001',
		issuer: null,
		published: true,
		certificateDocumentId: null,
		validFrom: null,
		validUntil: null,
		...review
	},
	changes: {
		slug: 'other',
		framework: 'SOC 2',
		issuer: 'Somebody',
		certificateDocumentId: 'document',
		validFrom: '2031-01-01',
		validUntil: '2031-12-31',
		...reviewChanges
	},
	waits: { published: { change: { published: false } } },
	reviewed: ['slug', 'framework', 'issuer', 'certificateDocumentId', 'validFrom', 'validUntil'],
	sentence:
		'Change the published certification “Item”: web address from “item” to “other”; framework from “ISO 27001” to “SOC 2”; issuer from none to “Somebody”; certificate document changed; valid from from none to “2031-01-01”; valid until from none to “2031-12-31”; owner changed; review interval in days from none to 90'
});

settingsRules<typeof updatePostureOp.input>('posture', {
	op: updatePostureOp,
	settings: {
		slug: 'item',
		status: 'current',
		linkKind: 'none',
		linkDocumentId: null,
		linkSection: null,
		linkUrl: null,
		published: true
	},
	stored: { publishedOthers: 0 },
	changes: {
		slug: 'other',
		status: 'on_request',
		linkKind: 'url',
		linkDocumentId: 'document',
		linkSection: 'documents',
		linkUrl: 'https://example.com'
	},
	waits: { published: { change: { published: false } } },
	reviewed: ['slug', 'status', 'linkKind', 'linkDocumentId', 'linkSection', 'linkUrl'],
	sentence:
		'Change the published posture statement “Item”: web address from “item” to “other”; status from “Current” to “On request”; link kind from “None” to “A web address”; linked document changed; linked section from none to “Documents”; link from none to “https://example.com”'
});

settingsRules<typeof updateSubprocessorOp.input>('subprocessors', {
	op: updateSubprocessorOp,
	settings: {
		slug: 'item',
		name: 'Acme',
		legalEntity: 'Acme GmbH',
		country: 'DE',
		region: 'EU',
		domain: null,
		published: true,
		hostingProvider: null,
		dpaUrl: null,
		startedAt: null,
		endedAt: null,
		...review
	},
	changes: {
		slug: 'other',
		name: 'Example',
		legalEntity: 'Example Ltd',
		country: 'FR',
		region: 'Paris',
		domain: 'acme.example',
		hostingProvider: 'Somebody',
		dpaUrl: 'https://acme.example/dpa',
		startedAt: '2031-01-01',
		endedAt: '2031-12-31',
		...reviewChanges
	},
	waits: {
		published: { change: { published: false } },
		endedAt: { change: { endedAt: '2031-12-31' } }
	},
	reviewed: [
		'slug',
		'name',
		'legalEntity',
		'country',
		'region',
		'domain',
		'hostingProvider',
		'dpaUrl',
		'startedAt',
		'endedAt'
	],
	sentence:
		'Change the published subprocessor “Item”: web address from “item” to “other”; name from “Acme” to “Example”; legal entity from “Acme GmbH” to “Example Ltd”; country from “DE” to “FR”; region from “EU” to “Paris”; website from none to “acme.example”; hosting provider from none to “Somebody”; DPA address from none to “https://acme.example/dpa”; start date from none to “2031-01-01”; owner changed; review interval in days from none to 90'
});

const group = (name: string) => ({
	id: name,
	updatedAt: new Date(0),
	label: () => `“${name}”`,
	agreement: () => 'none'
});

settingsRules<typeof updateDocumentOp.input>('documents', {
	op: updateDocumentOp,
	settings: { slug: 'item', categoryId: 'here', tier: 'public', groupIds: ['x', 'y'], ...review },
	stored: {
		...unmoved,
		status: 'published',
		groups: [group('X'), group('Y')],
		askedGroups: [group('X')]
	},
	changes: {
		slug: 'other',
		categoryId: 'there',
		tier: 'nda',
		groupIds: ['x'],
		...reviewChanges
	},
	reordered: { groupIds: ['y', 'x'] },
	waits: {
		tier: { change: { tier: 'request' } },
		groupIds: {
			change: { groupIds: ['x'] },
			stored: { tier: 'request' },
			refusedAs: { tier: 'tier' }
		},
		categoryId: { change: { categoryId: 'there' }, stored: moved, refusedAs: { tier: 'tier' } }
	},
	reviewed: ['slug', 'categoryId', 'groupIds'],
	sentence:
		'Change the published document “Item”: web address from “item” to “other”; category changed; owner changed; review interval in days from none to 90; document groups from “X” (agreement: none), “Y” (agreement: none) to “X” (agreement: none)'
});

settingsRules<typeof updateAnswerOp.input>('answers', {
	op: updateAnswerOp,
	settings: { slug: 'item', categoryId: 'here', published: true, tier: 'request', ...review },
	stored: { autoSendApprovedAt: null },
	changes: { slug: 'other', categoryId: 'there', tier: 'nda', ...reviewChanges },
	waits: {
		published: { change: { published: false } },
		tier: { change: { tier: 'public' } },
		reviewIntervalDays: {
			change: { reviewIntervalDays: 90 },
			stored: { autoSendApprovedAt: new Date(0) },
			refusedAs: { tier: 'tier' }
		}
	},
	reviewed: ['slug', 'categoryId'],
	sentence:
		'Change the published FAQ answer “Item”: web address from “item” to “other”; category changed; owner changed; review interval in days from none to 90'
});

settingsRules<typeof updateUpdateOp.input>('updates', {
	op: updateUpdateOp,
	settings: {
		slug: 'item',
		kind: 'advisory',
		publishedAt: '2031-01-01T00:00:00.000Z',
		subprocessors: [
			{ id: 'x', direction: 'added' },
			{ id: 'y', direction: 'added' }
		]
	},
	stored: {
		subprocessors: ['x:added', 'y:added'],
		links: [
			{ id: 'x', direction: 'added' },
			{ id: 'y', direction: 'added' }
		],
		subprocessorNames: { x: 'Acme', y: 'Example' }
	},
	changes: {
		slug: 'other',
		kind: 'document',
		publishedAt: '2031-02-01T00:00:00.000Z',
		subprocessors: [{ id: 'x', direction: 'removed' }]
	},
	reordered: {
		publishedAt: '2031-01-01T01:00:00+01:00',
		subprocessors: [
			{ id: 'y', direction: 'added' },
			{ id: 'x', direction: 'added' }
		]
	},
	waits: {
		publishedAt: { change: { publishedAt: null } },
		kind: { change: { kind: 'document' }, refusedAs: { publishedAt: 'publishedAt' } }
	},
	reviewed: ['slug', 'subprocessors'],
	sentence:
		'Change the dated update “Item”: web address from “item” to “other”; announces the removal of “Acme”, no longer its addition; no longer announces the addition of “Example”'
});
