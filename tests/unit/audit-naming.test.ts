import { describe, expect, it } from 'vitest';
import { resolveMetaAction, translationAction } from '../../src/lib/server/audit/naming';

describe('resolveMetaAction', () => {
	it.each([
		[false, true, 'answer.published'],
		[true, false, 'answer.withdrawn'],
		[true, true, 'answer.updated'],
		[false, false, 'answer.updated']
	])('live before %s, after %s: %s', (was, is, action) => {
		expect(resolveMetaAction('answer', was, is)).toBe(action);
	});

	it('names translation edits distinctly from meta edits', () => {
		expect(translationAction('document')).toBe('document.translation.updated');
	});
});
