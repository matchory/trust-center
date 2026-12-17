import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The certification operations (operations spec §Operations): the console's
 * actions, one to one, so their audit events are the console's events, plus
 * the concurrency check and the agent modes the console never needed.
 */
beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-certifications-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	return { db: getDb(), schema, getOperation, runOperation, confirmPendingAction };
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const certifications: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	if (certifications.length > 0) {
		await db.delete(schema.certification).where(inArray(schema.certification.id, certifications));
	}
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	if (clients.length > 0) {
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

async function person(): Promise<string> {
	const { db } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
	return id;
}

async function agentOf(staffId: string) {
	const { db, schema } = await modules();
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://agent-${randomUUID()}.example/client.json`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning({ id: schema.oauthClient.id });
	clients.push(client!.id);
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId: client!.id,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'admin'
		})
		.returning({ id: schema.oauthGrant.id });
	grants.push(grant!.id);
	return {
		kind: 'staff' as const,
		staffId,
		via: { kind: 'oauth' as const, grantId: grant!.id, clientHost: 'agent.example' }
	};
}

const inConsole = (staffId: string) => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'console' as const }
});
type Actor = ReturnType<typeof inConsole> | Awaited<ReturnType<typeof agentOf>>;

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await modules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor, input, { locale: 'en' });
}

async function caught(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error('expected a refusal');
}

type AdminCertification = {
	id: string;
	slug: string;
	framework: string;
	issuer: string | null;
	updatedAt: string;
	published: boolean;
};

async function newCertification(actor: Actor): Promise<AdminCertification> {
	const created = (await run('certifications.create', actor, {
		slug: `ops-cert-${randomUUID().slice(0, 8)}`,
		framework: 'ISO 27001',
		issuer: 'TÜV'
	})) as AdminCertification;
	certifications.push(created.id);
	return created;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

function updateInput(current: AdminCertification, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		framework: current.framework,
		issuer: current.issuer,
		position: 0,
		published: false,
		certificateDocumentId: null,
		validFrom: null,
		validUntil: null,
		...overrides
	};
}

describe('certification operations', () => {
	it('create without an issuer stores null', async () => {
		const id = await person();
		const created = (await run('certifications.create', inConsole(id), {
			slug: `ops-cert-${randomUUID().slice(0, 8)}`,
			framework: 'SOC 2',
			issuer: null
		})) as AdminCertification;
		certifications.push(created.id);

		expect(created.issuer).toBeNull();
		const [event] = await events('certification.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: { slug: created.slug, name: 'SOC 2', framework: 'SOC 2' }
		});
	});

	it('update writes certification.updated with the console meta', async () => {
		const id = await person();
		const created = await newCertification(inConsole(id));

		const updated = (await run(
			'certifications.update',
			inConsole(id),
			updateInput(created, { position: 4, issuer: null, validUntil: '2027-03-01' })
		)) as { position: number; issuer: string | null; validUntil: string | null };

		expect(updated).toMatchObject({ position: 4, issuer: null, validUntil: '2027-03-01' });
		const [event] = await events('certification.updated', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: {
				slug: created.slug,
				name: 'ISO 27001',
				framework: 'ISO 27001',
				issuer: null,
				position: 4,
				published: false,
				certificateDocumentId: null,
				validFrom: null,
				validUntil: '2027-03-01T00:00:00.000Z'
			}
		});
	});

	it('stale expectedUpdatedAt is a conflict and writes nothing', async () => {
		const id = await person();
		const created = await newCertification(inConsole(id));
		await run('certifications.update', inConsole(id), updateInput(created, { position: 1 }));

		expect(
			await caught(
				run('certifications.update', inConsole(id), updateInput(created, { position: 9 }))
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('certification.updated', created.id)).toHaveLength(1);
		const current = (await run('certifications.get', inConsole(id), { id: created.id })) as {
			position: number;
		};
		expect(current.position).toBe(1);
	});

	// The console marks the field that named the missing row, not the form.
	it('a certificate document that does not exist is invalid on certificateDocumentId', async () => {
		const id = await person();
		const created = await newCertification(inConsole(id));

		expect(
			await caught(
				run(
					'certifications.update',
					inConsole(id),
					updateInput(created, { certificateDocumentId: randomUUID() })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'certificateDocumentId' });
	});

	it('taken slug is a conflict on slug', async () => {
		const id = await person();
		const first = await newCertification(inConsole(id));
		const second = await newCertification(inConsole(id));

		expect(
			await caught(
				run('certifications.update', inConsole(id), updateInput(second, { slug: first.slug }))
			)
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	// A change that waits, sent with a version the agent read before somebody
	// else's edit, is a conflict at once: queued, it would take a pending slot
	// and fail only when the person confirms it (`pinUpdatedAt`).
	it('a stale publish through an agent is a conflict, and nothing waits', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newCertification(agent);
		expect(
			await caught(
				run(
					'certifications.update',
					agent,
					updateInput(created, { published: true, expectedUpdatedAt: '2999-01-01T00:00:00.000Z' })
				)
			)
		).toMatchObject({
			code: 'conflict',
			field: 'expectedUpdatedAt'
		});
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toEqual([]);
	});

	it('publishing through an agent needs confirmation; with other changes it is invalid on published', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newCertification(agent);

		expect(
			await caught(run('certifications.update', agent, updateInput(created, { published: true })))
		).toMatchObject({ code: 'confirmation_required', pendingActionId: expect.any(String) });
		expect(
			await caught(
				run('certifications.update', agent, updateInput(created, { published: true, position: 9 }))
			)
		).toMatchObject({ code: 'invalid', field: 'published' });

		const current = (await run('certifications.get', agent, {
			id: created.id
		})) as AdminCertification;
		expect(current.published).toBe(false);
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toHaveLength(1);
	});

	// A certification has one required translated field, so a locale cannot be
	// half-filled: the console skips one whose scope is empty. The half-filled
	// refusal is pinned on answers, which require two. What remains to refuse
	// here is a locale the deployment does not enable.
	it('set_translations skips an empty locale and refuses one that is not enabled', async () => {
		const id = await person();
		const created = await newCertification(inConsole(id));

		const result = (await run('certifications.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { en: { scope: '   ' }, de: { scope: 'Rechenzentrum' } }
		})) as {
			translations: { locale: string; scope: string }[];
			updatedAt: string;
		};
		expect(result.translations).toEqual([{ locale: 'de', scope: 'Rechenzentrum' }]);
		const [event] = await events('certification.translation.updated', created.id);
		expect(event).toMatchObject({ meta: { name: 'ISO 27001', locales: ['de'] } });

		expect(
			await caught(
				run('certifications.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: result.updatedAt,
					translations: { fr: { scope: 'Centre' } }
				})
			)
		).toMatchObject({ code: 'invalid', locale: 'fr' });
	});

	// OPS-DELETE-MODE-RACE: a person publishes the row while an agent's delete
	// is deciding its mode. The publish is held open until the delete is
	// waiting on the row, so the delete can only see it by locking: read
	// before its transaction, it saw a draft and deleted a published row.
	it('a delete racing a publish waits for it and asks for confirmation', async () => {
		const { db } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newCertification(inConsole(id));

		const other = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		let updated!: () => void;
		const published = new Promise<void>((resolve) => (updated = resolve));
		const publisher = other.begin(async (tx) => {
			await tx`update certification set published = true where id = ${created.id}`;
			updated();
			await held;
		});
		await published;

		const deleting = run('certifications.delete', agent, { id: created.id }).then(
			(value) => ({ value }),
			(error: unknown) => ({ error })
		);
		// Until the delete waits on the publisher's row lock.
		for (let tries = 0; ; tries++) {
			const [row] = (await db.execute(
				sql`select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock'`
			)) as unknown as { waiting: number }[];
			if (row!.waiting > 0) break;
			if (tries > 100) throw new Error('the delete never waited on the row');
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		release();
		await publisher;
		await other.end();

		expect(await deleting).toMatchObject({ error: { code: 'confirmation_required' } });
		expect(await run('certifications.get', agent, { id: created.id })).toMatchObject({
			published: true
		});
	});

	it('deleting a published certification through an agent needs confirmation', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newCertification(inConsole(id));
		await run('certifications.update', inConsole(id), updateInput(created, { published: true }));

		const refusal = (await caught(run('certifications.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal.code).toBe('confirmation_required');
		expect(await run('certifications.get', agent, { id: created.id })).toMatchObject({
			published: true
		});
		// A confirmed delete is audited as the person's, naming the agent and the
		// surface that confirmed (operations spec §Agent modes).
		const { confirmPendingAction, db } = await modules();
		const confirmed = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(confirmed.outcome).toBe('confirmed');
		const [deleted] = await events('certification.deleted', created.id);
		expect(deleted).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { name: 'ISO 27001', confirmedVia: 'console' }
		});
	});

	it('a pending delete fails as stale once the certification changed, and deletes nothing', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newCertification(inConsole(id));
		const published = (await run(
			'certifications.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminCertification;
		const junk = `tmp-test-${randomUUID().slice(0, 8)}`;
		const renamed = (await run(
			'certifications.update',
			agent,
			updateInput(published, { published: true, framework: junk })
		)) as AdminCertification;

		// A version the agent sends must be the current one: a made-up one is a
		// conflict, not a request. Sent none, the server's own read is pinned.
		expect(
			await caught(
				run('certifications.delete', agent, {
					id: created.id,
					expectedUpdatedAt: '2999-01-01T00:00:00.000Z'
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		const refusal = (await caught(run('certifications.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(waiting).toMatchObject({
			description: `Delete the published certification “${junk}”`,
			input: { id: created.id, expectedUpdatedAt: renamed.updatedAt }
		});

		await run(
			'certifications.update',
			agent,
			updateInput(renamed, { published: true, framework: created.framework })
		);

		const result = await confirmPendingAction(db, {
			id: waiting!.id,
			staffId: id,
			via: 'console'
		});
		expect(result).toMatchObject({
			outcome: 'failed',
			error: { code: 'conflict', field: 'expectedUpdatedAt' }
		});
		expect(await run('certifications.get', agent, { id: created.id })).toMatchObject({
			slug: created.slug,
			published: true
		});
		expect(await events('certification.deleted', created.id)).toHaveLength(0);
	});

	// What Postgres would refuse, or store without limit, is refused before it
	// is asked (see controls.update).
	it('a framework, a position and an issuer beyond their bounds, and a NUL, are invalid', async () => {
		const id = await person();
		const created = await newCertification(inConsole(id));
		const refused = async (overrides: Record<string, unknown>) =>
			caught(run('certifications.update', inConsole(id), updateInput(created, overrides)));

		expect(await refused({ framework: 'x'.repeat(201) })).toMatchObject({
			code: 'invalid',
			field: 'framework'
		});
		expect(await refused({ issuer: 'x'.repeat(201) })).toMatchObject({
			code: 'invalid',
			field: 'issuer'
		});
		expect(await refused({ issuer: 'T\u0000V' })).toMatchObject({
			code: 'invalid',
			field: 'issuer'
		});
		expect(await refused({ position: 3_000_000_000 })).toMatchObject({
			code: 'invalid',
			field: 'position'
		});
		// A slug is part of every link to the certification on the portal.
		expect(await refused({ slug: 'a'.repeat(201) })).toMatchObject({
			code: 'invalid',
			field: 'slug'
		});
		expect(
			await caught(
				run('certifications.create', inConsole(id), {
					slug: `ops-cert-${randomUUID().slice(0, 8)}`,
					framework: 'x'.repeat(201),
					issuer: null
				})
			)
		).toMatchObject({ code: 'invalid', field: 'framework' });
		// At the bound it is stored.
		expect(
			await run(
				'certifications.update',
				inConsole(id),
				updateInput(created, { framework: 'x'.repeat(200) })
			)
		).toMatchObject({ framework: 'x'.repeat(200) });
	});
});

// The console names things, it does not slug them (12 Dec 2026): a
// certification is created from its framework, and every sentence about it
// quotes the framework.
describe('a certification is named by its framework', () => {
	const framework = () => `ISO/IEC 27001:2022 ${randomUUID().slice(0, 8)}`;

	it('a create with no slug makes the slug from the framework, and takes its scope', async () => {
		const id = await person();
		const name = framework();
		const created = (await run('certifications.create', inConsole(id), {
			framework: name,
			issuer: null,
			translations: { de: { scope: 'Rechenzentrum' } }
		})) as AdminCertification & { translations: { locale: string; scope: string }[] };
		certifications.push(created.id);

		expect(created.slug).toBe(`iso-iec-27001-2022-${name.slice(-8)}`);
		expect(created.translations).toEqual([{ locale: 'de', scope: 'Rechenzentrum' }]);
		const [event] = await events('certification.created', created.id);
		expect(event?.meta).toEqual({ slug: created.slug, name, framework: name });
	});

	it('a second certification with the same framework gets the next free slug', async () => {
		const id = await person();
		const name = framework();
		const first = (await run('certifications.create', inConsole(id), {
			framework: name,
			issuer: null
		})) as AdminCertification;
		const second = (await run('certifications.create', inConsole(id), {
			framework: name,
			issuer: null
		})) as AdminCertification;
		certifications.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('the sentence a person confirms quotes the framework, not the slug', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const name = framework();
		const created = (await run('certifications.create', agent, {
			framework: name,
			issuer: null
		})) as AdminCertification;
		certifications.push(created.id);

		const refusal = (await caught(
			run('certifications.update', agent, updateInput(created, { published: true }))
		)) as { pendingActionId: string };
		const { db, schema } = await modules();
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(pending?.description).toBe(`Publish the certification “${name}”`);
	});

	it('the delete event names the certification as it read', async () => {
		const id = await person();
		const name = framework();
		const created = (await run('certifications.create', inConsole(id), {
			framework: name,
			issuer: null
		})) as AdminCertification;
		certifications.push(created.id);

		await run('certifications.delete', inConsole(id), { id: created.id });
		const [event] = await events('certification.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});
});
