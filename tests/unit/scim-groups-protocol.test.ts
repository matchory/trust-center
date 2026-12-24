import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
	applyGroupPatch,
	GROUP_SCHEMA,
	membersExcluded,
	parseGroupBody,
	parseGroupFilter,
	ScimError,
	type GroupFields
} from '../../src/lib/server/scim/protocol';

const A = randomUUID();
const B = randomUUID();
const C = randomUUID();
const GROUP: GroupFields = {
	displayName: 'Admins',
	externalId: 'ext-1',
	members: new Set([A, B])
};

const patch = (...Operations: unknown[]) => applyGroupPatch(GROUP, { Operations });

function scimType(run: () => unknown): string | undefined {
	try {
		run();
	} catch (error) {
		if (error instanceof ScimError) return error.scimType;
		throw error;
	}
	throw new Error('expected a ScimError');
}

describe('parseGroupBody', () => {
	it('keeps the name, the external id and the members', () => {
		expect(
			parseGroupBody({
				schemas: [GROUP_SCHEMA],
				displayName: 'Admins',
				externalId: 'ext-1',
				members: [{ value: A.toUpperCase(), display: 'Alice' }]
			})
		).toEqual({ displayName: 'Admins', externalId: 'ext-1', members: new Set([A]) });
	});

	it('tells a body that names no members from one with an empty list', () => {
		expect(parseGroupBody({ displayName: 'Admins' }).members).toBeNull();
		expect(parseGroupBody({ displayName: 'Admins', members: [] }).members).toEqual(new Set());
	});

	it('refuses a body without a name, or with a member that is no user id', () => {
		expect(scimType(() => parseGroupBody({}))).toBe('invalidValue');
		expect(
			scimType(() => parseGroupBody({ displayName: 'Admins', members: [{ value: 'alice' }] }))
		).toBe('invalidValue');
	});
});

describe('applyGroupPatch', () => {
	it('adds members to those there are', () => {
		expect(patch({ op: 'Add', path: 'members', value: [{ value: C }] }).members).toEqual(
			new Set([A, B, C])
		);
	});

	it.each([
		['a filter in the path', { op: 'remove', path: `members[value eq "${A}"]` }],
		['a list in the value', { op: 'Remove', path: 'members', value: [{ value: A }] }],
		['a path with the schema', { op: 'remove', path: `${GROUP_SCHEMA}:members[value eq "${A}"]` }]
	])('removes a member named by %s', (_, operation) => {
		expect(patch(operation).members).toEqual(new Set([B]));
	});

	it('empties the group when a removal names nobody', () => {
		expect(patch({ op: 'remove', path: 'members' }).members).toEqual(new Set());
	});

	it('replaces the members, with or without a path', () => {
		const value = [{ value: C }];
		expect(patch({ op: 'replace', path: 'members', value }).members).toEqual(new Set([C]));
		expect(patch({ op: 'replace', value: { members: value } }).members).toEqual(new Set([C]));
	});

	it('renames the group and leaves its members', () => {
		expect(patch({ op: 'replace', value: { id: 'x', displayName: 'Owners' } })).toEqual({
			...GROUP,
			displayName: 'Owners'
		});
	});

	it('refuses a removal it cannot carry out', () => {
		expect(scimType(() => patch({ op: 'remove' }))).toBe('noTarget');
		expect(scimType(() => patch({ op: 'remove', path: 'members[display eq "Alice"]' }))).toBe(
			'invalidPath'
		);
	});
});

describe('parseGroupFilter', () => {
	it('reads a name or an external id, and refuses anything else', () => {
		expect(parseGroupFilter('displayName eq "Trust \\"Center\\""')).toEqual({
			attribute: 'displayName',
			value: 'Trust "Center"'
		});
		expect(parseGroupFilter('externalId eq "ext-1"')).toEqual({
			attribute: 'externalId',
			value: 'ext-1'
		});
		expect(parseGroupFilter(null)).toBeNull();
		expect(scimType(() => parseGroupFilter('members eq "x"'))).toBe('invalidFilter');
	});
});

it('reads a request to leave the members out', () => {
	expect(membersExcluded(new URLSearchParams('excludedAttributes=meta,members'))).toBe(true);
	expect(membersExcluded(new URLSearchParams())).toBe(false);
});
