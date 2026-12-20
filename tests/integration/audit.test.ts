import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent } from '../../src/lib/server/db/schema';
import { queryEvents, recordEvent, type AuditActor } from '../../src/lib/server/audit';
import { rejectionCause } from '../helpers/db';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

describe('audit log', () => {
	it('records an event and reads it back by subject', async () => {
		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'requester', id: 'req-1' },
			subjectType: 'document',
			subjectId: 'doc-42',
			ip: '198.51.100.7',
			meta: { version: 3 }
		});

		const events = await queryEvents(db, { subjectType: 'document', subjectId: 'doc-42' });

		expect(events).toHaveLength(1);
		expect(events[0]?.action).toBe('document.downloaded');
		expect(events[0]?.actorId).toBe('req-1');
		expect(events[0]?.meta).toEqual({ version: 3 });
		expect(events[0]?.at).toBeInstanceOf(Date);
	});

	it('accepts a system actor without an id', async () => {
		await recordEvent(db, {
			action: 'grant.expired',
			actor: { type: 'system', id: null },
			subjectType: 'grant',
			subjectId: 'grant-9'
		});

		const events = await queryEvents(db, { subjectType: 'grant', subjectId: 'grant-9' });

		expect(events[0]?.actorType).toBe('system');
		expect(events[0]?.actorId).toBeNull();
	});

	it('returns events newest first and honours the limit', async () => {
		for (const n of [1, 2, 3]) {
			await recordEvent(db, {
				action: `staff.login.${n}`,
				actor: { type: 'staff', id: 'staff-ordering' },
				subjectType: 'staff',
				subjectId: 'ordering'
			});
		}

		const events = await queryEvents(db, { subjectType: 'staff', subjectId: 'ordering', limit: 2 });

		expect(events).toHaveLength(2);
		expect(events[0]?.action).toBe('staff.login.3');
		expect(events[1]?.action).toBe('staff.login.2');
	});

	it('rejects deletion at the database — audit_event is append-only', async () => {
		await recordEvent(db, {
			action: 'test.append-only-guard',
			actor: { type: 'system', id: null },
			subjectType: 'test',
			subjectId: 'append-only-guard'
		});

		expect(
			await rejectionCause(
				db.delete(auditEvent).where(eq(auditEvent.subjectId, 'append-only-guard'))
			)
		).toMatch(/append-only/);
	});

	it('permits clearing ip, ua and actor_id — the one pseudonymization exception', async () => {
		await recordEvent(db, {
			action: 'test.pseudonymize',
			actor: { type: 'requester', id: 'req-purge-me' },
			subjectType: 'test',
			subjectId: 'pseudonymize-allowed',
			ip: '198.51.100.7',
			ua: 'Mozilla/5.0'
		});

		await db
			.update(auditEvent)
			.set({ ip: null, ua: null, actorId: null })
			.where(eq(auditEvent.subjectId, 'pseudonymize-allowed'));

		const [row] = await queryEvents(db, {
			subjectType: 'test',
			subjectId: 'pseudonymize-allowed'
		});

		expect(row?.ip).toBeNull();
		expect(row?.ua).toBeNull();
		expect(row?.actorId).toBeNull();
		// The occurrence itself survives the purge — that is the whole point of
		// pseudonymizing rather than deleting.
		expect(row?.action).toBe('test.pseudonymize');
	});

	it('rejects rewriting ip to a different value rather than clearing it', async () => {
		await recordEvent(db, {
			action: 'test.pseudonymize',
			actor: { type: 'requester', id: 'req-2' },
			subjectType: 'test',
			subjectId: 'pseudonymize-rewrite',
			ip: '198.51.100.7'
		});

		expect(
			await rejectionCause(
				db
					.update(auditEvent)
					.set({ ip: '203.0.113.9' })
					.where(eq(auditEvent.subjectId, 'pseudonymize-rewrite'))
			)
		).toMatch(/never rewrite/);
	});

	it('rejects changing any column outside the pseudonymization set', async () => {
		await recordEvent(db, {
			action: 'test.immutable',
			actor: { type: 'system', id: null },
			subjectType: 'test',
			subjectId: 'immutable-action'
		});

		expect(
			await rejectionCause(
				db
					.update(auditEvent)
					.set({ action: 'test.rewritten' })
					.where(eq(auditEvent.subjectId, 'immutable-action'))
			)
		).toMatch(/append-only/);
	});

	// The agent columns (operations spec §Audit attribution) say who acted
	// through which agent. Neither holds requester data, so neither is on the
	// erasure list: both are as immutable as `action`.
	it('recordEvent stores via in actor_grant_id and actor_client_host', async () => {
		const grantId = crypto.randomUUID();
		await recordEvent(db, {
			action: 'test.via-agent',
			actor: { type: 'staff', id: crypto.randomUUID(), via: { grantId, clientHost: 'claude.ai' } },
			subjectType: 'test',
			subjectId: 'via-agent'
		});

		const [row] = await db
			.select({ grantId: auditEvent.actorGrantId, host: auditEvent.actorClientHost })
			.from(auditEvent)
			.where(eq(auditEvent.subjectId, 'via-agent'));
		expect(row).toEqual({ grantId, host: 'claude.ai' });
	});

	it('records a service actor with its credential', async () => {
		const principalId = crypto.randomUUID();
		const credentialId = crypto.randomUUID();
		await recordEvent(db, {
			action: 'test.service-actor',
			actor: { type: 'service', id: principalId, credentialId },
			subjectType: 'test',
			subjectId: 'service-actor'
		});

		const [row] = await db
			.select({
				type: auditEvent.actorType,
				id: auditEvent.actorId,
				credentialId: auditEvent.actorCredentialId
			})
			.from(auditEvent)
			.where(eq(auditEvent.subjectId, 'service-actor'));
		expect(row).toEqual({ type: 'service', id: principalId, credentialId });
	});

	it('recordEvent without via leaves both null', async () => {
		await recordEvent(db, {
			action: 'test.no-agent',
			actor: { type: 'staff', id: crypto.randomUUID() },
			subjectType: 'test',
			subjectId: 'no-agent'
		});

		const [row] = await db
			.select({ grantId: auditEvent.actorGrantId, host: auditEvent.actorClientHost })
			.from(auditEvent)
			.where(eq(auditEvent.subjectId, 'no-agent'));
		expect(row).toEqual({ grantId: null, host: null });
	});

	it('rejects an UPDATE of actor_grant_id', async () => {
		await recordEvent(db, {
			action: 'test.grant-immutable',
			actor: { type: 'system', id: null },
			subjectType: 'test',
			subjectId: 'grant-immutable'
		});

		expect(
			await rejectionCause(
				db.execute(
					sql`UPDATE audit_event SET actor_grant_id = gen_random_uuid() WHERE subject_id = 'grant-immutable'`
				)
			)
		).toMatch(/append-only/);
	});

	it('rejects an UPDATE of actor_client_host', async () => {
		await recordEvent(db, {
			action: 'test.client-host-immutable',
			actor: { type: 'system', id: null },
			subjectType: 'test',
			subjectId: 'client-host-immutable'
		});

		expect(
			await rejectionCause(
				db.execute(
					sql`UPDATE audit_event SET actor_client_host = 'claude.ai' WHERE subject_id = 'client-host-immutable'`
				)
			)
		).toMatch(/append-only/);
	});

	it('rejects redacting meta, which must never hold requester personal data', async () => {
		await recordEvent(db, {
			action: 'test.meta-immutable',
			actor: { type: 'system', id: null },
			subjectType: 'test',
			subjectId: 'meta-immutable',
			meta: { documentId: 'doc-1' }
		});

		expect(
			await rejectionCause(
				db.update(auditEvent).set({ meta: {} }).where(eq(auditEvent.subjectId, 'meta-immutable'))
			)
		).toMatch(/append-only/);
	});

	it('rejects truncation, which row-level delete triggers do not catch', async () => {
		// CASCADE, or the foreign key from `audit_event_xid` refuses first and the
		// trigger this test is about never runs.
		expect(await rejectionCause(db.execute(sql`TRUNCATE TABLE "audit_event" CASCADE`))).toMatch(
			/audit_event is append-only: the table cannot be truncated/
		);
	});

	// Keyed by `AuditActor['type']`, so a variant added to the union without a
	// case here does not compile — and then does not pass, until the migration
	// widens `audit_event_actor_type_check` to permit it. That is the whole
	// point: the union is a TypeScript claim about a value the database has the
	// final say on, and `recordEvent` writes `actor.type` verbatim.
	it('accepts every actor the AuditActor union defines', async () => {
		const actors: Record<AuditActor['type'], AuditActor> = {
			staff: { type: 'staff', id: '7c2c4f4e-0000-4000-8000-000000000001' },
			'staff-unresolved': { type: 'staff-unresolved', id: null },
			requester: { type: 'requester', id: 'req-actor-1' },
			subscriber: { type: 'subscriber', id: 'sub-actor-1' },
			system: { type: 'system', id: null },
			'api-token': { type: 'api-token', id: '7c2c4f4e-0000-4000-8000-000000000002' },
			service: { type: 'service', id: '7c2c4f4e-0000-4000-8000-000000000003' },
			scim: { type: 'scim', id: '7c2c4f4e-0000-4000-8000-000000000004' }
		};

		for (const actor of Object.values(actors)) {
			await recordEvent(db, {
				action: 'test.actor-accepted',
				actor,
				subjectType: 'actor-coverage',
				subjectId: actor.type
			});
		}

		const events = await queryEvents(db, { subjectType: 'actor-coverage' });
		expect(events.map((event) => event.actorType).sort()).toEqual(Object.keys(actors).sort());
	});

	it('rejects an actor_type outside those the application defines', async () => {
		expect(
			await rejectionCause(
				db.execute(
					sql`INSERT INTO "audit_event" ("actor_type", "action") VALUES ('anonymous', 'test.bad-actor')`
				)
			)
		).toMatch(/actor_type/);
	});
});
