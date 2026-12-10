import { describe, expect, it } from 'vitest';
import { domainCounts, parseInviteAddresses } from '../../src/lib/admin/invite-addresses';

describe('parseInviteAddresses', () => {
	it('splits what a mail client or a spreadsheet column pastes', () => {
		expect(
			parseInviteAddresses(' A@acme.example, b@acme.example;\nc@other.example\t d@acme.example ')
		).toEqual(['a@acme.example', 'b@acme.example', 'c@other.example', 'd@acme.example']);
	});

	it('invites a person pasted twice once', () => {
		expect(parseInviteAddresses('a@acme.example\nA@ACME.example')).toEqual(['a@acme.example']);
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
