import { describe, expect, it } from 'vitest';
import {
	applyPatch,
	MAX_PAGE_SIZE,
	parseFilter,
	parsePaging,
	parseUserBody,
	ScimError,
	USER_SCHEMA,
	type UserFields
} from '../../src/lib/server/scim/protocol';

const ALICE: UserFields = {
	userName: 'alice@acme.example',
	externalId: 'ext-1',
	displayName: 'Alice',
	active: true
};

function scimType(run: () => unknown): string | undefined {
	try {
		run();
	} catch (error) {
		if (error instanceof ScimError) return error.scimType;
		throw error;
	}
	throw new Error('expected a ScimError');
}

describe('parseUserBody', () => {
	it('keeps the four attributes and ignores the rest an IdP maps', () => {
		expect(
			parseUserBody({
				schemas: [USER_SCHEMA],
				userName: ' alice@acme.example ',
				externalId: 'ext-1',
				displayName: 'Alice',
				active: true,
				emails: [{ value: 'alice@acme.example', primary: true }],
				name: { givenName: 'Alice' }
			})
		).toEqual(ALICE);
	});

	it('defaults active to true and missing text to null', () => {
		expect(parseUserBody({ userName: 'bob' })).toEqual({
			userName: 'bob',
			externalId: null,
			displayName: null,
			active: true
		});
	});

	it('refuses a body without a userName', () => {
		expect(scimType(() => parseUserBody({ displayName: 'x' }))).toBe('invalidValue');
	});

	it('names the attribute that failed rather than blaming userName', () => {
		expect(() => parseUserBody({ userName: 'bob', displayName: 'x'.repeat(300) })).toThrow(
			/^displayName /
		);
	});
});

describe('applyPatch', () => {
	it("reads Entra ID's deactivation, a string boolean with a path", () => {
		const next = applyPatch(ALICE, {
			Operations: [{ op: 'Replace', path: 'active', value: 'False' }]
		});

		expect(next.active).toBe(false);
	});

	it('reads an operation without a path as an object of attributes', () => {
		const next = applyPatch(ALICE, {
			Operations: [{ op: 'replace', value: { active: false, displayName: 'Alice B' } }]
		});

		expect(next).toEqual({ ...ALICE, active: false, displayName: 'Alice B' });
	});

	it('accepts a path prefixed with the core schema URN', () => {
		const next = applyPatch(ALICE, {
			Operations: [{ op: 'replace', path: `${USER_SCHEMA}:userName`, value: 'alice@new.example' }]
		});

		expect(next.userName).toBe('alice@new.example');
	});

	it('ignores attributes it does not keep rather than refusing the call', () => {
		const next = applyPatch(ALICE, {
			Operations: [
				{ op: 'Add', path: 'emails[type eq "work"].value', value: 'a@acme.example' },
				{ op: 'Replace', path: 'name.familyName', value: 'B' }
			]
		});

		expect(next).toEqual(ALICE);
	});

	it('removes an optional attribute and refuses to remove userName or active', () => {
		expect(
			applyPatch(ALICE, { Operations: [{ op: 'remove', path: 'externalId' }] }).externalId
		).toBeNull();
		expect(
			scimType(() => applyPatch(ALICE, { Operations: [{ op: 'remove', path: 'active' }] }))
		).toBe('mutability');
	});

	it('refuses a value it keeps but cannot read', () => {
		expect(
			scimType(() =>
				applyPatch(ALICE, { Operations: [{ op: 'replace', path: 'active', value: 'maybe' }] })
			)
		).toBe('invalidValue');
	});

	it('does not change the record it was given', () => {
		applyPatch(ALICE, { Operations: [{ op: 'replace', path: 'active', value: false }] });
		expect(ALICE.active).toBe(true);
	});
});

describe('parseFilter', () => {
	it('reads the existence checks IdP clients send', () => {
		expect(parseFilter('userName eq "alice@acme.example"')).toEqual({
			attribute: 'userName',
			value: 'alice@acme.example'
		});
		expect(parseFilter('externalId EQ "a\\"b"')).toEqual({ attribute: 'externalId', value: 'a"b' });
	});

	it('treats no filter as none and refuses any other expression', () => {
		expect(parseFilter(null)).toBeNull();
		expect(scimType(() => parseFilter('userName sw "a"'))).toBe('invalidFilter');
		expect(scimType(() => parseFilter('userName eq "a" or active eq true'))).toBe('invalidFilter');
	});
});

describe('parsePaging', () => {
	it('is 1-based and clamps the count rather than refusing it', () => {
		expect(parsePaging(new URLSearchParams(''))).toEqual({ startIndex: 1, count: MAX_PAGE_SIZE });
		expect(parsePaging(new URLSearchParams('startIndex=0&count=1000'))).toEqual({
			startIndex: 1,
			count: MAX_PAGE_SIZE
		});
		expect(parsePaging(new URLSearchParams('startIndex=11&count=10'))).toEqual({
			startIndex: 11,
			count: 10
		});
	});

	it('caps a startIndex past what an OFFSET can hold', () => {
		const { startIndex } = parsePaging(new URLSearchParams('startIndex=99999999999999999999'));
		expect(startIndex).toBeLessThanOrEqual(2 ** 31);
	});
});
