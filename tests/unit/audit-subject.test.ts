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
		// The verb list is already exhaustive against META_KEYS — `audit-tone.test.ts`
		// is what holds that line. This asserts the second map agrees with the first,
		// so a verb added there and forgotten here is a failure rather than a blank.
		const missing = Object.keys(AUDIT_VERB_TONE).filter((verb) => !(verb in AUDIT_VERB_SENTENCE));

		expect(missing).toEqual([]);
	});

	it('has both a named and a bare form for every subject kind', () => {
		// Both forms, always. A kind that is named today can stop being named
		// tomorrow — a content row is deleted and its lookup returns nothing — and
		// the bare form is what the ledger falls back to. An absent one renders
		// `undefined` into a compliance record.
		for (const kind of SUBJECT_KINDS) {
			expect(typeof SUBJECT_NOUN[kind].named, kind).toBe('function');
			expect(typeof SUBJECT_NOUN[kind].bare, kind).toBe('function');
		}
	});

	// The locale is pinned on every assertion below. `baseLocale` is `de` and the
	// unit suite runs outside `hooks.server.ts`'s AsyncLocalStorage, so an
	// unpinned assertion would be asserting the environment rather than the
	// sentence — and would start failing the day an operator's LOCALES changed.
	it('renders a representative sentence in English', () => {
		const subject = SUBJECT_NOUN.api_token.named({ name: 'SIEM export' }, EN);

		expect(AUDIT_VERB_SENTENCE.created({ actor: 'l.reiter', subject }, EN)).toBe(
			'l.reiter created API token “SIEM export”'
		);
	});

	it('renders the bare form when there is no name', () => {
		const subject = SUBJECT_NOUN.label.bare(undefined, EN);

		expect(AUDIT_VERB_SENTENCE.deleted({ actor: 'k.ito', subject }, EN)).toBe(
			'k.ito deleted a label'
		);
	});

	it('renders the same sentence in German, with the verb in second position', () => {
		// The reason these are per-verb templates rather than one `{actor} {verb}
		// {subject}` frame: German word order is part of the translation and no
		// shared frame can carry it.
		//
		// Preterite rather than the perfect `hat … gelöscht`, and that is a
		// legibility decision rather than a register one. The cell truncates, so a
		// tense that parks the verb at the end loses the verb first — the first
		// German capture of this screen read `… hat die Anfrage von p.kowalski@…`
		// with `genehmigt` cut off.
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
		// The clause and the key are declared together so the action map's test
		// below can check the key against `META_KEYS[action]`. A clause with no key
		// could not be checked at all.
		for (const [key, detail] of Object.entries(DETAIL)) {
			expect(detail.metaKey, key).toBeTruthy();
		}
	});
});

describe('the audit subject map', () => {
	it('declares a subject for every action META_KEYS declares', () => {
		// The exhaustiveness that matters, and it cannot be a compile error: action
		// names are strings in a `Record<string, …>`, so a new action type-checks
		// fine and would render the unknown-action fallback forever. This names the
		// action it did not know, so the fix is one line.
		const undeclared = Object.keys(META_KEYS).filter((action) => !(action in AUDIT_SUBJECT));

		expect(undeclared).toEqual([]);
	});

	it('declares no subject for an action META_KEYS does not have', () => {
		// The other direction. An action renamed in META_KEYS leaves a dead entry
		// here that renders for nothing and reads as coverage it is not.
		const orphaned = Object.keys(AUDIT_SUBJECT).filter((action) => !(action in META_KEYS));

		expect(orphaned).toEqual([]);
	});

	it('never reads a meta key its action does not publish', () => {
		// The check `audit-tone` had no equivalent of, and the cheapest one here.
		// `applyMetaFreeze` drops an undeclared key at the write, so a spec naming
		// one renders a blank cell with nothing anywhere to notice — a silent hole
		// in a compliance record. Both the name source and the detail clause read
		// `meta`, so both are checked.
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
		// `resolveAuditNames` probes staff_user, requester, api_token and document,
		// plus the three tables that resolve *through* to a requester. A spec asking
		// for a lookup of anything else resolves to nothing and silently degrades to
		// the bare noun, which reads as a design choice rather than as a bug.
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
		// 39 of the 91 actions land here, and it is the cheaper half of the design:
		// `pattern` is the rule's name as it read on the day of the event, which is
		// what `access/attribution.ts` argues for and a join could not give.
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
		// The console names things, it does not slug them (12 Dec 2026). The log is
		// append-only, so events written before carry only the slug, and still read.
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
		// The branch A5 does not draw. `purgeRequester` blanks the row rather than
		// deleting it — `purged-<uuid>@invalid` — so a renderer that naively joins
		// prints that into a compliance record, which is worse than the uuid it
		// replaced.
		expect(
			auditSubjectSentence(
				row(),
				{ ...STAFF, 'access_grant:grant-1': { label: null, erased: true } },
				EN
			)
		).toBe('l.reiter revoked the grant for an erased requester');
	});

	it('reads in German as the thing acted on, whatever the subject resolves to', () => {
		// A revoked grant is a grant, not a person; an approved request from an
		// erased person is still a request. The verb takes the noun it means.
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

	it('falls back to the actor type when actor_id resolves to nothing', () => {
		// `purgeRequester` nulls `actor_id`, so an erased actor has no id at all —
		// and neither does an anonymous public download, which writes
		// `{type: 'requester', id: null}`. The two are indistinguishable by
		// construction and the sentence must not claim to tell them apart.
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
		).toBe('someone downloaded the file of document soc2-type-ii — version 4');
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
		// A declared key may still be null or missing — `filterAction` is null on an
		// unfiltered export — and a dangling em dash is worse than no clause.
		expect(
			auditSubjectSentence(
				row({ action: 'audit_export.generated', subjectType: null, subjectId: null, meta: {} }),
				STAFF,
				EN
			)
		).toBe('l.reiter generated an audit log export');
	});

	it('explains a reason code the system writes, and keeps the code', () => {
		// The code is what an auditor finds in the export; the sentence spares the
		// lookup. Both, so a screen and a CSV can be compared.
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
				'the agent of l.reiter (agent.example) collected its first tokens'
			],
			['oauth_grant.token_refreshed', 'the agent of l.reiter (agent.example) renewed its tokens'],
			[
				'oauth_grant.assertion_exchanged',
				'the agent of l.reiter (agent.example) exchanged an identity assertion for an access token'
			],
			['oauth_grant.revoked', 'the agent of l.reiter (agent.example) ended its own connection'],
			['mcp.call_refused', 'the agent of l.reiter (agent.example) made a call and was refused'],
			['api_v2.call_refused', 'the agent of l.reiter (agent.example) made a call and was refused']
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
			).toBe('the agent of l.reiter (agent.example) updated control mfa');
		});

		it('reads as the agent’s in German too', () => {
			expect(auditSubjectSentence(agent('oauth_grant.token_refreshed'), STAFF, DE)).toBe(
				'der Agent von l.reiter (agent.example) erneuerte seine Tokens'
			);
		});

		// The person revoking in the console carries no agent: the person in person.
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

		// No agent connection is involved, so the shared template's "through
		// {subject}" (an oauth_grant noun read off a clientHost it has none of) was false.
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

		// The server issued the token, not the client: "X issued a token for X".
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
		// What an operator typed is theirs, and reads as typed.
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
		// Reachable from the page, not from a write: `recordEvent` refuses an
		// undeclared action, but the log is append-only and never pruned, so it
		// holds rows written by every version that ever ran — including one whose
		// action name a later release stopped declaring.
		expect(auditSubjectSentence(row({ action: 'something.invented' }), STAFF, EN)).toBe(
			'l.reiter: something.invented'
		);
	});

	it('renders every declared action without throwing and without a blank', () => {
		// The sweep. Not a snapshot — a snapshot of 91 sentences is a file nobody
		// reads and every message edit rewrites. This asserts the two properties
		// that actually matter: it never throws, and it never produces an empty
		// string or a stray `undefined` from a missing message.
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
