import { describe, expect, it } from 'vitest';
import {
	isValidPattern,
	matchesFilter,
	matchesPattern,
	topicFilter,
	topicOf
} from '../../src/lib/server/egress/filter';

describe('matchesPattern', () => {
	it('matches an exact action', () => {
		expect(matchesPattern('access_request.approved', 'access_request.approved')).toBe(true);
		expect(matchesPattern('access_request.approved', 'access_request.denied')).toBe(false);
	});

	it('matches every segment below a trailing wildcard', () => {
		expect(matchesPattern('a.*', 'a.b')).toBe(true);
		expect(matchesPattern('a.*', 'a.b.c')).toBe(true);
	});

	it('does not match the prefix itself', () => {
		expect(matchesPattern('a.*', 'a')).toBe(false);
	});

	it('does not match a longer first segment', () => {
		expect(matchesPattern('a.*', 'ab.c')).toBe(false);
	});

	it('treats an underscore as a literal, not a wildcard', () => {
		expect(matchesPattern('staff.login_failed', 'staff.login_failed')).toBe(true);
		expect(matchesPattern('staff.login_failed', 'staff.loginXfailed')).toBe(false);
		expect(matchesPattern('staff.login_failed', 'staff.login.denied')).toBe(false);
	});

	it('does not treat a dot as a regex wildcard', () => {
		expect(matchesPattern('a.b', 'aXb')).toBe(false);
	});
});

describe('isValidPattern', () => {
	it('accepts an exact name and a trailing wildcard', () => {
		expect(isValidPattern('access_request.approved')).toBe(true);
		expect(isValidPattern('access_request.*')).toBe(true);
		expect(isValidPattern('control.*')).toBe(true);
	});

	it('rejects anything a general pattern engine would need', () => {
		for (const pattern of ['*', '*.approved', 'a.*.b', 'a.**', 'a.b*', '', 'a b', 'a.B']) {
			expect(isValidPattern(pattern), pattern).toBe(false);
		}
	});
});

describe('matchesFilter', () => {
	it('matches the events of a topic, and a pattern as before', () => {
		const filter = topicFilter('downloads');
		expect(topicOf(filter)).toBe('downloads');
		expect(matchesFilter(filter, 'document.downloaded')).toBe(true);
		expect(matchesFilter(filter, 'document.expired')).toBe(false);
		expect(matchesFilter('document.*', 'document.expired')).toBe(true);
	});

	it('keeps a topic out of what a webhook can be given', () => {
		expect(isValidPattern(topicFilter('downloads'))).toBe(false);
		expect(topicOf('downloads')).toBeUndefined();
		expect(matchesFilter('topic:toString', 'toString')).toBe(false);
	});
});
