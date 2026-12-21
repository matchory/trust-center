import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
	domainCounts,
	isInviteAddress,
	parseInviteAddresses,
	splitInviteEntries
} from '../../src/lib/admin/invite-addresses';

describe('parseInviteAddresses', () => {
	it('splits what a mail client or a spreadsheet column pastes', () => {
		expect(
			parseInviteAddresses(' A@acme.example, b@acme.example;\nc@other.example\t d@acme.example ')
		).toEqual(['a@acme.example', 'b@acme.example', 'c@other.example', 'd@acme.example']);
	});

	it('invites a person pasted twice once', () => {
		expect(parseInviteAddresses('a@acme.example\nA@ACME.example')).toEqual(['a@acme.example']);
	});

	it('takes the addresses out of a mail client’s To field and drops the names', () => {
		const pasted = '"Jane Doe" <jane@acme.com>, Max <max@acme.com>';

		expect(parseInviteAddresses(pasted)).toEqual(['jane@acme.com', 'max@acme.com']);
		expect(domainCounts(parseInviteAddresses(pasted))).toEqual([{ domain: 'acme.com', count: 2 }]);
	});

	it('keeps a comma inside a quoted name from splitting the entry', () => {
		expect(parseInviteAddresses('"Doe, Jane" <Jane@Acme.com>;\nbare@other.example')).toEqual([
			'jane@acme.com',
			'bare@other.example'
		]);
	});

	it('reads an empty field as no addresses', () => {
		expect(parseInviteAddresses(' \n, ')).toEqual([]);
	});
});

describe('domainCounts', () => {
	it('counts per domain in first-seen order', () => {
		expect(
			domainCounts(['a@acme.example', 'c@other.example', 'b@acme.example', 'not-an-address'])
		).toEqual([
			{ domain: 'acme.example', count: 2 },
			{ domain: 'other.example', count: 1 },
			{ domain: '', count: 1 }
		]);
	});
});

describe('isInviteAddress', () => {
	// The field decides in the browser what the action decides on the server;
	// the two must never disagree, so it is held to the schema the action used.
	const schema = z.string().email().max(254);
	const long = `someone@${Array.from({ length: 120 }, () => 'a').join('.')}.example`;

	it.each([
		'jane@acme.example',
		'jane.doe+trust@sub.acme.example',
		'not-an-address',
		'jane@',
		'@acme.example',
		'jane@acme',
		'jane doe@acme.example',
		long,
		long.padStart(255, 'x')
	])('agrees with zod about %s', (address) => {
		expect(isInviteAddress(address)).toBe(schema.safeParse(address).success);
	});
});

describe('splitInviteEntries', () => {
	it('keeps each entry as it was written, repeats and capitals included', () => {
		expect(splitInviteEntries('Not-An-Address, a@ACME.example, a@acme.example')).toEqual([
			'Not-An-Address',
			'a@ACME.example',
			'a@acme.example'
		]);
	});
});
