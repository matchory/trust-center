import { describe, expect, it } from 'vitest';
import { noticeCoverage } from '../../src/lib/server/content/subprocessors';

const MAR = new Date('2026-03-01T00:00:00Z');

// Owner decision 2026-12-21, "record what each post announces": a live update
// covers the change it says it announces, and no date window decides it.
describe('noticeCoverage', () => {
	it('warns when a published addition has no live post announcing it', () => {
		expect(noticeCoverage({ published: true, endedAt: null, announced: [] })).toBe(
			'addition-unannounced'
		);
	});

	// The negative matters as much as the positive: a badge that also fires on
	// announced changes is noise, and noise is what P4.10 is about.
	it('does not warn when a live post announces the addition', () => {
		expect(noticeCoverage({ published: true, endedAt: null, announced: ['added'] })).toBeNull();
	});

	// The case the old date window got wrong: an announcement ahead of the start
	// is the notice a processing agreement asks for, and the post says what it is.
	it('takes a post announcing the addition as cover wherever its date falls', () => {
		expect(
			noticeCoverage({ published: true, endedAt: MAR, announced: ['added', 'removed'] })
		).toBeNull();
	});

	it('warns when an ended subprocessor has no live post announcing its removal', () => {
		expect(noticeCoverage({ published: true, endedAt: MAR, announced: ['added'] })).toBe(
			'removal-unannounced'
		);
	});

	// The case the direction exists for: added silently, and the only post is
	// the one announcing the REMOVAL. It must not clear the addition warning on
	// the strength of a post announcing the opposite fact.
	it('reports the unannounced addition when only the removal was announced', () => {
		expect(noticeCoverage({ published: true, endedAt: MAR, announced: ['removed'] })).toBe(
			'addition-unannounced'
		);
	});

	// A removal announced for a subprocessor with no end yet is no addition.
	it('does not count a removal as the addition while there is no end', () => {
		expect(noticeCoverage({ published: true, endedAt: null, announced: ['removed'] })).toBe(
			'addition-unannounced'
		);
	});

	// Rule 2: the removal is checked first because it is the live obligation and
	// only one badge is shown. This is the only shape where the order is
	// observable — both conditions true at once — so without it, swapping the
	// two `if` branches passes the whole suite.
	it('reports the removal when the addition is also unannounced', () => {
		expect(noticeCoverage({ published: true, endedAt: MAR, announced: [] })).toBe(
			'removal-unannounced'
		);
	});

	it('says nothing about an unpublished subprocessor', () => {
		expect(noticeCoverage({ published: false, endedAt: MAR, announced: [] })).toBeNull();
	});
});
