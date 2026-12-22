import { describe, expect, it } from 'vitest';
import { AUDIT_VERB_TONE, auditTone, DESTRUCTIVE_VERBS } from '../../src/lib/admin/audit-tone';
import { META_KEYS } from '../../src/lib/server/audit/meta-keys';

const verbOf = (action: string) => action.slice(action.lastIndexOf('.') + 1);

describe('the audit tone map', () => {
	it('knows the verb of every declared action', () => {
		const unknown = Object.keys(META_KEYS)
			.map(verbOf)
			.filter((verb) => !(verb in AUDIT_VERB_TONE));

		expect([...new Set(unknown)]).toEqual([]);
	});

	it('never reads a destructive verb as neutral', () => {
		for (const verb of DESTRUCTIVE_VERBS) {
			expect(AUDIT_VERB_TONE[verb], verb).toBe('danger');
		}
	});

	it('reads the four representative outcomes', () => {
		expect(auditTone('access_request.approved')).toBe('ok');
		expect(auditTone('access_request.denied')).toBe('danger');
		expect(auditTone('document.updated')).toBe('neutral');
		expect(auditTone('audit_export.generated')).toBe('info');
	});

	it('falls back to neutral for an action it has never seen', () => {
		expect(auditTone('something.invented')).toBe('neutral');
		expect(auditTone('nodotsatall')).toBe('neutral');
	});
});
