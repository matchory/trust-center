import { describe, expect, it } from 'vitest';
import { AUDIT_VERB_TONE, auditTone, DESTRUCTIVE_VERBS } from '../../src/lib/admin/audit-tone';
import { META_KEYS } from '../../src/lib/server/audit/meta-keys';

/** The verb is the last dot-separated segment: `access_request.info_requested`
 *  is `info_requested`, and `nda_template_version.retired` is `retired`. */
const verbOf = (action: string) => action.slice(action.lastIndexOf('.') + 1);

describe('the audit tone map', () => {
	it('knows the verb of every declared action', () => {
		// The exhaustiveness that matters, and it cannot be a compile error:
		// action names are strings in a `Record<string, …>`, so a new action with
		// a new verb type-checks fine and would silently render neutral. This is
		// what notices. It names the verb it did not know, so the fix is one line.
		const unknown = Object.keys(META_KEYS)
			.map(verbOf)
			.filter((verb) => !(verb in AUDIT_VERB_TONE));

		expect([...new Set(unknown)]).toEqual([]);
	});

	it('never reads a destructive verb as neutral', () => {
		// The one direction a mistake is expensive in. A routine `updated` shown
		// in danger is noise; a `purged` or a `revoked` shown in neutral is a
		// ledger that does not distinguish the rows an auditor came for.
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
		// Reachable from the *page*, not from a write: `recordEvent` refuses an
		// undeclared action, but the log is append-only and holds rows written by
		// every version that ever ran — including one whose action name a later
		// release stopped declaring. The ledger must render it, not crash on it.
		expect(auditTone('something.invented')).toBe('neutral');
		expect(auditTone('nodotsatall')).toBe('neutral');
	});
});
