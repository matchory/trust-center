import { describe, expect, it } from 'vitest';
import { noticeCoverage } from '../../src/lib/server/content/subprocessors';

const MAR = new Date('2026-03-01T00:00:00Z');

describe('noticeCoverage', () => {
	it('warns when a published addition has no live post announcing it', () => {
		expect(noticeCoverage({ published: true, endedAt: null, announced: [] })).toBe(
			'addition-unannounced'
		);
	});

	it('does not warn when a live post announces the addition', () => {
		expect(noticeCoverage({ published: true, endedAt: null, announced: ['added'] })).toBeNull();
	});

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

	it('reports the unannounced addition when only the removal was announced', () => {
		expect(noticeCoverage({ published: true, endedAt: MAR, announced: ['removed'] })).toBe(
			'addition-unannounced'
		);
	});

	it('does not count a removal as the addition while there is no end', () => {
		expect(noticeCoverage({ published: true, endedAt: null, announced: ['removed'] })).toBe(
			'addition-unannounced'
		);
	});

	// Both conditions at once is the only shape in which the order of the checks shows.
	it('reports the removal when the addition is also unannounced', () => {
		expect(noticeCoverage({ published: true, endedAt: MAR, announced: [] })).toBe(
			'removal-unannounced'
		);
	});

	it('says nothing about an unpublished subprocessor', () => {
		expect(noticeCoverage({ published: false, endedAt: MAR, announced: [] })).toBeNull();
	});
});
