import { describe, expect, it } from 'vitest';
import { offeredTopics } from '../../src/lib/portal/update-kinds';

describe('offeredTopics', () => {
	it('offers a topic only while the portal shows what it is about', () => {
		expect(offeredTopics([], false)).toEqual([]);
		// Controls are no topic: a portal of controls alone offers nothing.
		expect(offeredTopics(['controls', 'faq'], false)).toEqual([]);
		expect(offeredTopics(['documents', 'subprocessors'], false)).toEqual([
			'document',
			'subprocessor'
		]);
		// Advisories have no section and are announced on the updates page.
		expect(offeredTopics(['updates'], true)).toEqual(['certification', 'advisory']);
	});
});
