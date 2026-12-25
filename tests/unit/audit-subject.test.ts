import { describe, expect, it } from 'vitest';
import { AUDIT_VERB_TONE } from '../../src/lib/admin/audit-tone';
import {
	AUDIT_SUBJECT,
	AUDIT_VERB_SENTENCE,
	DETAIL,
	LOOKUP_KINDS,
	SUBJECT_KINDS,
	SUBJECT_NOUN,
	auditSubjectSentence,
	type SentenceRow
} from '../../src/lib/admin/audit-subject';
import { META_KEYS } from '../../src/lib/server/audit/meta-keys';

const EN = { locale: 'en' } as const;
const DE = { locale: 'de' } as const;

describe('the audit sentence vocabulary', () => {
	it('has a sentence template for every verb the tone map knows', () => {
		const missing = Object.keys(AUDIT_VERB_TONE).filter((verb) => !(verb in AUDIT_VERB_SENTENCE));

		expect(missing).toEqual([]);
	});

	it('has both a named and a bare form for every subject kind', () => {
		for (const kind of SUBJECT_KINDS) {
			expect(typeof SUBJECT_NOUN[kind].named, kind).toBe('function');
			expect(typeof SUBJECT_NOUN[kind].bare, kind).toBe('function');
		}
	});

	// The locale is pinned throughout: outside the hook's AsyncLocalStorage the environment would
	// decide.
	it('renders a representative sentence in English', () => {
		const subject = SUBJECT_NOUN.service_principal.named({ name: 'SIEM export' }, EN);

		expect(AUDIT_VERB_SENTENCE.created({ actor: 'l.reiter', subject }, EN)).toBe(
			'l.reiter created API client “SIEM export”'
		);
	});

	it('renders the bare form when there is no name', () => {
		const subject = SUBJECT_NOUN.label.bare(undefined, EN);

		expect(AUDIT_VERB_SENTENCE.deleted({ actor: 'k.ito', subject }, EN)).toBe(
			'k.ito deleted a label'
		);
	});

	it('renders the same sentence in German, with the verb in second position', () => {
		// Preterite: the cell truncates, and the perfect would lose the verb at its end.
		const subject = SUBJECT_NOUN.label.bare(undefined, DE);

		expect(AUDIT_VERB_SENTENCE.deleted({ actor: 'k.ito', subject }, DE)).toBe(
			'k.ito löschte ein Merkmal'
		);
	});

	it('names the languages a change touched, never their codes', () => {
		expect(DETAIL.locales.render(['de', 'en'], DE)).toBe('Deutsch, Englisch');
		expect(DETAIL.locales.render(['de', 'en'], { locale: 'en' })).toBe('German, English');
	});

	it('names the meta key every detail clause reads', () => {
		for (const [key, detail] of Object.entries(DETAIL)) {
			expect(detail.metaKey, key).toBeTruthy();
		}
	});
});

describe('the audit subject map', () => {
	it('declares a subject for every action META_KEYS declares', () => {
		// Action names are plain strings, so a new one type-checks and would only render the fallback.
		const undeclared = Object.keys(META_KEYS).filter((action) => !(action in AUDIT_SUBJECT));

		expect(undeclared).toEqual([]);
	});

	it('declares no subject for an action META_KEYS does not have', () => {
		const orphaned = Object.keys(AUDIT_SUBJECT).filter((action) => !(action in META_KEYS));

		expect(orphaned).toEqual([]);
	});

	it('never reads a meta key its action does not publish', () => {
		// `applyMetaFreeze` drops an undeclared key at the write, so naming one here would render a
		// blank.
		const bad: string[] = [];

		for (const [action, spec] of Object.entries(AUDIT_SUBJECT)) {
			const declared = META_KEYS[action] ?? [];
			if (spec.name.from === 'meta' && !declared.includes(spec.name.key)) {
				bad.push(`${action} reads meta.${spec.name.key}`);
			}
			if (
				spec.name.from === 'meta' &&
				spec.name.fallback &&
				!declared.includes(spec.name.fallback)
			) {
				bad.push(`${action} falls back to meta.${spec.name.fallback}`);
			}
			if (spec.detail && !declared.includes(DETAIL[spec.detail].metaKey)) {
				bad.push(`${action} details on meta.${DETAIL[spec.detail].metaKey}`);
			}
		}

		expect(bad).toEqual([]);
	});

	it('looks up only the kinds the resolver can probe', () => {
		// A kind `resolveAuditNames` does not probe silently falls back to the bare noun.
		const unprobed = Object.entries(AUDIT_SUBJECT)
			.filter(([, spec]) => spec.name.from === 'lookup' && !LOOKUP_KINDS.has(spec.kind))
			.map(([action]) => action);

		expect(unprobed).toEqual([]);
	});

	it('declares a kind the noun map has a word for', () => {
		const unnamed = Object.entries(AUDIT_SUBJECT)
			.filter(([, spec]) => !(spec.kind in SUBJECT_NOUN))
			.map(([action]) => action);

		expect(unnamed).toEqual([]);
	});
});

const row = (over: Partial<SentenceRow> = {}): SentenceRow => ({
	action: 'access_grant.revoked',
	actorType: 'staff',
	actorId: 'staff-1',
	subjectType: 'access_grant',
	subjectId: 'grant-1',
	meta: null,
	...over
});

const STAFF = { 'staff:staff-1': { label: 'l.reiter', erased: false } };

describe('the audit sentence', () => {
	it('says why the system closed a grant', () => {
		const closed = (reason: string) =>
			auditSubjectSentence(
				row({
					action: 'access_grant.closed',
					actorType: 'system',
					actorId: null,
					meta: { reason }
				}),
				{},
				{ locale: 'en' }
			);
		expect(closed('agreement_not_accepted')).toContain(
			'an agreement was not accepted before its deadline'
		);
		expect(closed('requester_erased')).toContain('the requester’s data was erased');
	});

	it('says that a deactivated account belongs to nobody here', () => {
		const event = row({
			action: 'scim_user.deactivation_unmatched',
			actorType: 'scim',
			subjectType: 'scim_user',
			meta: { userName: 'k.ito@acme.example' }
		});

		expect(auditSubjectSentence(event, {}, EN)).toBe(
			'The identity provider deactivated the account “k.ito@acme.example”, which belongs to no staff member here'
		);
		expect(auditSubjectSentence(event, {}, DE)).toBe(
			'Der Identitätsanbieter deaktivierte das Konto „k.ito@acme.example“, das hier zu keinem Teammitglied gehört'
		);
	});

	it('names the actor and the subject', () => {
		expect(
			auditSubjectSentence(
				row(),
				{
					...STAFF,
					'access_grant:grant-1': { label: 's.oyelaran@zollern.example', erased: false }
				},
				EN
			)
		).toBe('l.reiter revoked the grant for s.oyelaran@zollern.example');
	});

	it('reads a name out of meta without any lookup', () => {
		expect(
			auditSubjectSentence(
				row({
					action: 'access_rule.created',
					subjectType: 'access_rule',
					meta: { pattern: '*.acme.example' }
				}),
				STAFF,
				EN
			)
		).toBe('l.reiter created access rule *.acme.example');
	});

	it('names a content item by the name it had, and an older event by its slug', () => {
		const control = (meta: Record<string, unknown>) =>
			auditSubjectSentence(
				row({ action: 'control.updated', subjectType: 'control', meta }),
				STAFF,
				EN
			);
		expect(control({ name: 'Encrypted backups', slug: 'encrypted-backups' })).toContain(
			'Encrypted backups'
		);
		expect(control({ name: 'Encrypted backups', slug: 'encrypted-backups' })).not.toContain(
			'encrypted-backups'
		);
		expect(control({ slug: 'encrypted-backups' })).toContain('encrypted-backups');
	});

	it('says `erased requester` rather than the blanked address', () => {
		// `purgeRequester` blanks the row to `purged-<uuid>@invalid`, which must not be shown as a
		// name.
		expect(
			auditSubjectSentence(
				row(),
				{ ...STAFF, 'access_grant:grant-1': { label: null, erased: true } },
				EN
			)
		).toBe('l.reiter revoked the grant for an erased requester');
	});

	it('reads in German as the thing acted on, whatever the subject resolves to', () => {
		const grant = { 'access_grant:grant-1': { label: 's.o@zollern.example', erased: false } };
		const erasedGrant = { 'access_grant:grant-1': { label: null, erased: true } };
		const request = row({
			action: 'access_request.approved',
			subjectType: 'access_request',
			subjectId: 'req-1'
		});

		expect(auditSubjectSentence(row(), { ...STAFF, ...grant }, DE)).toBe(
			'l.reiter widerrief die Freigabe für s.o@zollern.example'
		);
		expect(auditSubjectSentence(row(), { ...STAFF, ...erasedGrant }, DE)).toBe(
			'l.reiter widerrief die Freigabe für eine gelöschte Person'
		);
		expect(
			auditSubjectSentence(row({ action: 'access_grant.invited' }), { ...STAFF, ...grant }, DE)
		).toBe('l.reiter richtete die Freigabe für s.o@zollern.example per Einladung ein');
		expect(
			auditSubjectSentence(
				request,
				{ ...STAFF, 'access_request:req-1': { label: null, erased: true } },
				DE
			)
		).toBe('l.reiter nahm die Anfrage einer gelöschten Person an');
	});

	it('opens with a capital, unless it opens with a name', () => {
		const pending = row({
			action: 'access_request.pending',
			actorType: 'system',
			actorId: null,
			subjectType: 'access_request',
			subjectId: 'req-1'
		});
		const from = { 'access_request:req-1': { label: 's.o@zollern.example', erased: false } };
		expect(auditSubjectSentence(pending, from, EN)).toBe(
			'The request from s.o@zollern.example was sent for review'
		);
		expect(auditSubjectSentence(pending, from, DE)).toBe(
			'Die Anfrage von s.o@zollern.example wurde zur Prüfung vorgelegt'
		);
		expect(auditSubjectSentence(row({ actorId: null }), {}, DE)).toBe(
			'Ein Teammitglied widerrief eine Freigabe'
		);
		expect(auditSubjectSentence(row({ action: 'plan.unknown' }), STAFF, EN)).toBe(
			'l.reiter: plan.unknown'
		);
	});

	it('falls back to the actor type when actor_id resolves to nothing', () => {
		expect(
			auditSubjectSentence(
				row({
					action: 'document.downloaded',
					actorType: 'requester',
					actorId: null,
					subjectType: 'document_file',
					subjectId: 'file-1',
					meta: { version: 4 }
				}),
				{ 'document_file:file-1': { label: 'soc2-type-ii', erased: false } },
				EN
			)
		).toBe('Someone downloaded the file of document soc2-type-ii — version 4');
	});

	it('falls back to the bare noun when a lookup finds nothing', () => {
		expect(auditSubjectSentence(row(), STAFF, EN)).toBe('l.reiter revoked a grant');
	});

	it('reads a name straight off subject_id where subject_id is the name', () => {
		expect(
			auditSubjectSentence(
				row({
					action: 'settings.branding.updated',
					subjectType: 'setting',
					subjectId: 'branding',
					meta: { changed: 3 }
				}),
				STAFF,
				EN
			)
		).toBe('l.reiter updated the Branding settings — 3 changes');
	});

	it('omits the clause when a declared key is absent from meta', () => {
		expect(
			auditSubjectSentence(
				row({ action: 'audit_export.generated', subjectType: null, subjectId: null, meta: {} }),
				STAFF,
				EN
			)
		).toBe('l.reiter generated an audit log export');
	});

	it('explains a reason code the system writes, and keeps the code', () => {
		expect(
			auditSubjectSentence(
				row({ action: 'staff.login.denied', meta: { reason: 'scim_inactive' } }),
				STAFF,
				EN
			)
		).toContain('— the account is deactivated in the identity provider (scim_inactive)');
	});

	it('says why the token endpoint turned a code away', () => {
		expect(
			auditSubjectSentence(
				row({
					action: 'oauth_grant.code_exchange_refused',
					actorType: 'system',
					actorId: null,
					subjectType: 'oauth_grant',
					meta: { clientHost: 'agent.example', reason: 'wrong_verifier' }
				}),
				{},
				EN
			)
		).toMatch(
			/refused to issue tokens for the agent connection to agent\.example — the proof that the same client was asking did not match \(wrong_verifier\)$/
		);
	});

	describe('an event an agent made for its person', () => {
		const agent = (action: string, over: Partial<SentenceRow> = {}) =>
			row({
				action,
				actorClientHost: 'agent.example',
				subjectType: 'oauth_grant',
				meta: { clientHost: 'agent.example' },
				...over
			});

		it.each([
			[
				'oauth_grant.code_exchanged',
				'The agent of l.reiter (agent.example) collected its first tokens'
			],
			['oauth_grant.token_refreshed', 'The agent of l.reiter (agent.example) renewed its tokens'],
			[
				'oauth_grant.assertion_exchanged',
				'The agent of l.reiter (agent.example) exchanged an identity assertion for an access token'
			],
			['oauth_grant.revoked', 'The agent of l.reiter (agent.example) ended its own connection'],
			['mcp.call_refused', 'The agent of l.reiter (agent.example) made a call and was refused'],
			['api_v2.call_refused', 'The agent of l.reiter (agent.example) made a call and was refused']
		])('%s reads as the agent’s', (action, sentence) => {
			expect(auditSubjectSentence(agent(action), STAFF, EN)).toBe(sentence);
		});

		it('an operation it ran reads as the agent’s, with its subject', () => {
			expect(
				auditSubjectSentence(
					agent('control.updated', { subjectType: 'control', meta: { slug: 'mfa' } }),
					STAFF,
					EN
				)
			).toBe('The agent of l.reiter (agent.example) updated control mfa');
		});

		it('reads as the agent’s in German too', () => {
			expect(auditSubjectSentence(agent('oauth_grant.token_refreshed'), STAFF, DE)).toBe(
				'Der Agent von l.reiter (agent.example) erneuerte seine Tokens'
			);
		});

		it('a revocation the person made reads as theirs', () => {
			expect(
				auditSubjectSentence(
					row({
						action: 'oauth_grant.revoked',
						subjectType: 'oauth_grant',
						meta: { clientHost: 'agent.example' }
					}),
					STAFF,
					EN
				)
			).toBe('l.reiter revoked the agent connection to agent.example');
		});
	});

	describe('an event an API client made on its own behalf', () => {
		const NAMES = { 'service_principal:sp-1': { label: 'nightly-sync', erased: false } };
		const service = (action: string, meta: Record<string, unknown>) =>
			row({
				action,
				actorType: 'service',
				actorId: 'sp-1',
				subjectType: 'service_principal',
				subjectId: 'sp-1',
				meta
			});

		it('a refused call names the scope it lacked', () => {
			const refused = service('api_v2.call_refused', {
				operation: 'controls.update',
				scope: 'content:write'
			});

			expect(auditSubjectSentence(refused, NAMES, EN)).toBe(
				'nightly-sync was refused a call — it needs the scope content:write'
			);
			expect(auditSubjectSentence(refused, NAMES, DE)).toBe(
				'nightly-sync versuchte einen Aufruf und wurde abgewiesen — dafür fehlt der Scope content:write'
			);
		});

		it('a refused call with no scope to name ends at the refusal', () => {
			expect(
				auditSubjectSentence(service('api_v2.call_refused', { operation: 'staff.list' }), NAMES, EN)
			).toBe('nightly-sync was refused a call');
		});

		it('an issued token reads as issued to the client', () => {
			const issued = service('service_principal.token_issued', { scopes: ['content:read'] });

			expect(auditSubjectSentence(issued, NAMES, EN)).toBe(
				'API client “nightly-sync” was issued a token'
			);
			expect(auditSubjectSentence(issued, NAMES, DE)).toBe(
				'Für den API-Client „nightly-sync“ wurde ein Token ausgestellt'
			);
		});

		it('a grant’s refused call still names its connection and no scope', () => {
			expect(
				auditSubjectSentence(
					row({
						action: 'api_v2.call_refused',
						subjectType: 'oauth_grant',
						meta: { operation: 'controls.update', clientHost: 'agent.example' }
					}),
					STAFF,
					EN
				)
			).toBe('l.reiter was refused a call through the agent connection to agent.example');
		});
	});

	it('says why a bearer token was turned away', () => {
		expect(
			auditSubjectSentence(
				row({
					action: 'oauth_grant.access_token_refused',
					actorType: 'system',
					actorId: null,
					subjectType: 'oauth_grant',
					meta: { clientHost: 'agent.example', reason: 'grant_revoked' }
				}),
				{},
				EN
			)
		).toMatch(
			/refused an access token for the agent connection to agent\.example — the connection had been ended \(grant_revoked\)$/
		);
	});

	it('says why the server ended a connection when a sign-in found no role', () => {
		expect(
			auditSubjectSentence(
				row({
					action: 'oauth_grant.revoked',
					actorType: 'system',
					actorId: null,
					subjectType: 'oauth_grant',
					meta: {
						clientHost: 'agent.example',
						resource: 'https://t.example/mcp',
						reason: 'no_role'
					}
				}),
				{},
				EN
			)
		).toMatch(
			/ — the person is no longer in a group authorised to use this trust center \(no_role\)$/
		);
	});

	it('reads the reasons the system writes in English in the reader’s language', () => {
		const disabled = (reason: string) =>
			auditSubjectSentence(
				row({
					action: 'event_endpoint.disabled',
					actorType: 'system',
					actorId: null,
					subjectType: 'event_endpoint',
					meta: { name: 'Teams', reason }
				}),
				{},
				DE
			);

		expect(disabled('no delivery succeeded in 24 hours')).toContain(
			'Automatisch deaktiviert, weil 24 Stunden lang keine Zustellung gelungen ist.'
		);
		expect(disabled('disabled by an operator')).toContain(
			'— Ohne Angabe eines Grundes deaktiviert.'
		);
		expect(disabled('Wartungsfenster')).toContain('— Wartungsfenster');
	});

	it('names approved tiers and a role in words, not as stored', () => {
		expect(
			auditSubjectSentence(
				row({
					action: 'access_request.approved',
					subjectType: 'access_request',
					meta: { tiers: ['request', 'nda'] }
				}),
				STAFF,
				EN
			)
		).toContain('— All documents marked “On request”, All documents marked “NDA required”');
		expect(
			auditSubjectSentence(
				row({ action: 'staff.login.succeeded', meta: { role: 'approver' } }),
				STAFF,
				DE
			)
		).toContain('— Prüfung');
	});

	it('renders an action it has never seen rather than throwing', () => {
		// The append-only log still holds rows whose action a later release stopped declaring.
		expect(auditSubjectSentence(row({ action: 'something.invented' }), STAFF, EN)).toBe(
			'l.reiter: something.invented'
		);
	});

	it('renders every declared action without throwing and without a blank', () => {
		for (const action of Object.keys(META_KEYS)) {
			const sentence = auditSubjectSentence(
				row({ action, subjectType: null, subjectId: null, meta: {} }),
				STAFF,
				EN
			);

			expect(sentence, action).toBeTruthy();
			expect(sentence, action).not.toContain('undefined');
		}
	});
});
