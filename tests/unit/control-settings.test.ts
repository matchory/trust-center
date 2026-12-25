import { describe, expect, it } from 'vitest';
import { updateControlOp } from '../../src/lib/server/ops/content/controls';

type Input = Parameters<typeof updateControlOp.run>[1];
type Current = Awaited<ReturnType<NonNullable<typeof updateControlOp.current>>>;

const settings = {
	slug: 'backups',
	groupId: 'group-a',
	status: 'implemented',
	published: true,
	evidence: ['x', 'y'],
	ownerStaffId: null,
	reviewIntervalDays: null
} as const;
const stored = {
	...settings,
	moved: { gained: [], lost: [] },
	readable: true,
	label: '“Backups”',
	target: { slug: 'group-b', names: { en: 'Operations' } }
} as unknown as Current;

const CHANGES = {
	slug: { slug: 'restores' },
	groupId: { groupId: 'group-b' },
	status: { status: 'planned' },
	evidence: { evidence: ['x'] },
	ownerStaffId: { ownerStaffId: 'someone' },
	reviewIntervalDays: { reviewIntervalDays: 90 }
} satisfies Record<Exclude<keyof typeof settings, 'published'>, Partial<Input>>;
const FIELDS = Object.keys(CHANGES) as (keyof typeof CHANGES)[];

const asked = (change: Partial<Input>) => ({ id: 'id', ...settings, ...change }) as Input;
const mode = updateControlOp.agent as (input: Input, current: Current) => string;
const waitsInReview = (change: Partial<Input>) =>
	updateControlOp.review!.when!(asked(change), stored);

const WAITS = {
	published: { change: { published: false }, current: stored },
	status: { change: { status: 'not_applicable' }, current: stored },
	groupId: {
		change: { groupId: 'group-b' },
		current: { ...stored, moved: { gained: ['de'], lost: [] } } as Current
	}
} satisfies Record<string, { change: Partial<Input>; current: Current }>;

describe.each(Object.entries(WAITS))('a control’s %s that waits', (field, { change, current }) => {
	it('waits alone, reordered evidence included', () => {
		expect(mode(asked({ ...change, evidence: ['y', 'x'] }), current)).toBe('confirm');
	});

	it.each(FIELDS.filter((other) => other !== field))('is refused together with %s', (other) => {
		expect(() => mode(asked({ ...CHANGES[other], ...change }), current)).toThrow(
			expect.objectContaining({ code: 'invalid', field })
		);
	});
});

it('under review, every setting but the owner and the interval waits', () => {
	expect(FIELDS.filter((field) => waitsInReview(CHANGES[field]))).toEqual([
		'slug',
		'groupId',
		'status',
		'evidence'
	]);
	expect(waitsInReview({ evidence: ['y', 'x'] })).toBe(false);
});

it('the sentence names every setting that changes', () => {
	const everything = Object.assign({}, ...Object.values(CHANGES)) as Partial<Input>;
	expect(updateControlOp.describe!(asked(everything), stored, 'en')).toMatchInlineSnapshot(
		`"Change the published control “Backups”: web address from “backups” to “restores”; group changed; status from “implemented” to “planned”; evidence changed; owner changed; review interval in days from none to 90"`
	);
});
