import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { seedStaff } from '../setup/fixtures';

/**
 * The FAQ answer operations (operations spec §Operations): the console's actions,
 * one to one, so their audit events are the console's events, plus the
 * concurrency check and the agent modes the console never needed.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-answers-'))
	});
	const { db } = await modules();
	categoryId = await insertAnswerCategory(db, 'ops-answers');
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
const answers: string[] = [];
let categoryId: string;
/** The reorder tests' own categories, each holding only the answers its test made. */
const categories: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	await deleteAnswerCategories(db, categories);
	if (answers.length > 0) await db.delete(schema.answer).where(inArray(schema.answer.id, answers));
	// After the answers: a category that still holds one is RESTRICT.
	if (categoryId) {
		await db.delete(schema.answerCategory).where(eq(schema.answerCategory.id, categoryId));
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

type AdminAnswer = {
	id: string;
	slug: string;
	position: number;
	updatedAt: string;
	published: boolean;
	tier: string;
};

async function newAnswer(actor: Actor): Promise<AdminAnswer> {
	const created = (await run('answers.create', actor, {
		slug: `ops-answer-${randomUUID().slice(0, 8)}`,
		categoryId
	})) as AdminAnswer;
	answers.push(created.id);
	return created;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

function updateInput(current: AdminAnswer, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		categoryId,
		published: false,
		tier: 'request',
		ownerStaffId: null,
		reviewIntervalDays: null,
		...overrides
	};
}

describe('answer operations', () => {
	it('create writes answer.created and starts unpublished on the request tier', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		expect(created).toMatchObject({ published: false, tier: 'request' });
		const [event] = await events('answer.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: { slug: created.slug, categoryId, tier: 'request' }
		});
	});

	it('update writes answer.updated, and answer.published once published on the public tier, as the console does', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		const updated = (await run(
			'answers.update',
			inConsole(id),
			updateInput(created)
		)) as AdminAnswer;
		const gated = (await run(
			'answers.update',
			inConsole(id),
			updateInput(updated, { published: true })
		)) as AdminAnswer;
		await run(
			'answers.update',
			inConsole(id),
			updateInput(gated, { published: true, tier: 'public' })
		);

		// Published on a gated tier is not on the public FAQ, so it is an update.
		expect(await events('answer.updated', created.id)).toHaveLength(2);
		const [published] = await events('answer.published', created.id);
		expect(published).toMatchObject({
			meta: { slug: created.slug, categoryId, published: true, tier: 'public' }
		});
	});

	it('stale expectedUpdatedAt is a conflict', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		await run('answers.update', inConsole(id), updateInput(created));

		expect(
			await caught(
				run('answers.update', inConsole(id), updateInput(created, { slug: `${created.slug}-7` }))
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
	});

	// The order is `answers.reorder`'s: an old client's position is stripped
	// and ignored, never a second way to write it.
	it('a position sent to update is ignored', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		const updated = (await run(
			'answers.update',
			inConsole(id),
			updateInput(created, { position: 7 })
		)) as AdminAnswer;
		expect(updated.position).toBe(created.position);
		const [event] = await events('answer.updated', created.id);
		expect(event?.meta).not.toHaveProperty('position');
	});

	it('a category that does not exist is invalid on categoryId', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		const missing = randomUUID();

		expect(
			await caught(
				run('answers.update', inConsole(id), updateInput(created, { categoryId: missing }))
			)
		).toMatchObject({ code: 'invalid', field: 'categoryId' });
		expect(
			await caught(
				run('answers.create', inConsole(id), {
					slug: `ops-answer-${randomUUID().slice(0, 8)}`,
					categoryId: missing
				})
			)
		).toMatchObject({ code: 'invalid', field: 'categoryId' });
	});

	it('taken slug is a conflict on slug', async () => {
		const id = await person();
		const first = await newAnswer(inConsole(id));
		const second = await newAnswer(inConsole(id));

		expect(
			await caught(run('answers.update', inConsole(id), updateInput(second, { slug: first.slug })))
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	// A change that waits, sent with a version the agent read before somebody
	// else's edit, is a conflict at once: queued, it would take a pending slot
	// and fail only when the person confirms it (`pinUpdatedAt`).
	it('publishing an answer with a stale version is a conflict, and nothing waits', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(agent);
		expect(
			await caught(
				run(
					'answers.update',
					agent,
					updateInput(created, {
						published: true,
						expectedUpdatedAt: '2999-01-01T00:00:00.000Z'
					})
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

	it('publishing an answer through an agent needs confirmation; an unpublished edit runs', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(agent);

		expect(
			await caught(run('answers.update', agent, updateInput(created, { published: true })))
		).toMatchObject({ code: 'confirmation_required' });
		await run('answers.update', agent, updateInput(created, { slug: `${created.slug}-4` }));
		const [event] = await events('answer.updated', created.id);
		expect(event).toMatchObject({ actorId: id, actorClientHost: 'agent.example' });
	});

	it('publishing an answer through an agent while changing anything else is refused', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(agent);

		for (const other of [{ slug: `${created.slug}-x` }, { tier: 'public' }]) {
			expect(
				await caught(
					run('answers.update', agent, updateInput(created, { published: true, ...other }))
				)
			).toMatchObject({ code: 'invalid', field: 'published' });
		}
	});

	it('confirming an agent publish publishes it, as the person', async () => {
		const { confirmPendingAction, db } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(agent);
		const refusal = (await caught(
			run('answers.update', agent, updateInput(created, { published: true }))
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');

		await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});

		const [event] = await events('answer.updated', created.id);
		expect(event).toMatchObject({ meta: { published: true, confirmedVia: 'console' } });
	});

	it("an admin confirming another person's agent publish is named on the answer's own events", async () => {
		const { confirmPendingAction, db, schema } = await modules();
		const owner = await person();
		const admin = await person();
		await db.update(schema.staffUser).set({ role: 'admin' }).where(eq(schema.staffUser.id, admin));
		const agent = await agentOf(owner);
		const created = await newAnswer(agent);
		const refusal = (await caught(
			run('answers.update', agent, updateInput(created, { published: true }))
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');

		const decided = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: admin,
			via: 'console'
		});
		expect(decided.outcome).toBe('confirmed');

		// The answer's own events name who approved it, as actor or as `confirmedBy`.
		const written = [
			...(await events('answer.updated', created.id)),
			...(await events('answer.published', created.id))
		];
		expect(written.length).toBeGreaterThan(0);
		for (const event of written) {
			const meta = (event.meta ?? {}) as Record<string, unknown>;
			expect({
				action: event.action,
				confirmer: event.actorId === admin ? admin : meta.confirmedBy
			}).toEqual({ action: event.action, confirmer: admin });
		}
	});

	it('changing the tier of an unpublished answer through an agent runs; of a published one needs confirmation', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(inConsole(id));

		const moved = (await run(
			'answers.update',
			agent,
			updateInput(created, { tier: 'nda' })
		)) as AdminAnswer;
		expect(moved.tier).toBe('nda');

		const published = (await run(
			'answers.update',
			inConsole(id),
			updateInput(moved, { tier: 'nda', published: true })
		)) as AdminAnswer;
		expect(
			await caught(
				run('answers.update', agent, updateInput(published, { tier: 'public', published: true }))
			)
		).toMatchObject({ code: 'confirmation_required' });
		// A published answer's other fields stay the agent's to edit.
		const edited = (await run(
			'answers.update',
			agent,
			updateInput(published, { tier: 'nda', published: true, slug: `${published.slug}-9` })
		)) as AdminAnswer;
		expect(edited).toMatchObject({
			slug: `${published.slug}-9`,
			tier: 'nda',
			published: true
		});
	});

	it('an agent changing only the owner or review interval of a published answer is applied', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(inConsole(id));
		const published = (await run(
			'answers.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminAnswer;

		const edited = (await run(
			'answers.update',
			agent,
			updateInput(published, { published: true, ownerStaffId: id, reviewIntervalDays: 30 })
		)) as AdminAnswer & { ownerStaffId: string | null; reviewIntervalDays: number | null };
		expect(edited).toMatchObject({ published: true, ownerStaffId: id, reviewIntervalDays: 30 });
	});

	it('a tier change waits with the sentence a person reads, and confirming applies it', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(inConsole(id));
		let current = (await run(
			'answers.update',
			inConsole(id),
			updateInput(created, { published: true, tier: 'nda' })
		)) as AdminAnswer;
		const label = created.slug;

		// nda -> request, request -> public, public -> nda: one case of each wording.
		const cases = [
			['request', `Move the published FAQ answer ${label} from the nda tier to request`],
			['public', `Make the published FAQ answer ${label} public`],
			['nda', `Take the published FAQ answer ${label} out of the public tier, to nda`]
		] as const;
		for (const [tier, sentence] of cases) {
			const refusal = (await caught(
				run('answers.update', agent, updateInput(current, { published: true, tier }))
			)) as { code: string; pendingActionId: string };
			expect(refusal.code).toBe('confirmation_required');
			const [pending] = await db
				.select({ description: schema.pendingAction.description })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(pending!.description).toBe(sentence);

			const confirmed = await confirmPendingAction(db, {
				id: refusal.pendingActionId,
				staffId: id,
				via: 'console'
			});
			expect(confirmed.outcome).toBe('confirmed');
			current = (await run('answers.get', inConsole(id), { id: created.id })) as AdminAnswer;
			expect(current.tier).toBe(tier);
		}

		const confirmedEvents = (await events('answer.updated', created.id)).filter(
			(event) => (event.meta as { confirmedVia?: string }).confirmedVia === 'console'
		);
		const published = await events('answer.published', created.id);
		// Two of the three landed on a gated tier (updated); the public one is `published`.
		expect(confirmedEvents).toHaveLength(2);
		expect(published[0]!.meta).toMatchObject({ tier: 'public', confirmedVia: 'console' });
	});

	it('changing the tier of a published answer along with anything else is refused on tier', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(inConsole(id));
		const published = (await run(
			'answers.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminAnswer;

		expect(
			await caught(
				run(
					'answers.update',
					agent,
					updateInput(published, { published: true, tier: 'public', slug: `${created.slug}-x` })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'tier' });
	});

	it('owner and review interval are saved, audited and cleared with null', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		const set = (await run(
			'answers.update',
			inConsole(id),
			updateInput(created, { ownerStaffId: id, reviewIntervalDays: 90 })
		)) as AdminAnswer & { ownerStaffId: string | null; reviewIntervalDays: number | null };
		expect(set).toMatchObject({ ownerStaffId: id, reviewIntervalDays: 90 });
		const [event] = await events('answer.updated', created.id);
		expect(event).toMatchObject({ meta: { ownerStaffId: id, reviewIntervalDays: 90 } });

		const cleared = (await run('answers.update', inConsole(id), updateInput(set))) as typeof set;
		expect(cleared).toMatchObject({ ownerStaffId: null, reviewIntervalDays: null });
	});

	it('an owner who does not exist is invalid on ownerStaffId', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		expect(
			await caught(
				run('answers.update', inConsole(id), updateInput(created, { ownerStaffId: randomUUID() }))
			)
		).toMatchObject({ code: 'invalid', field: 'ownerStaffId' });
	});

	it('a review interval outside 1 to 1095 is invalid', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		for (const reviewIntervalDays of [0, 1096]) {
			expect(
				await caught(
					run('answers.update', inConsole(id), updateInput(created, { reviewIntervalDays }))
				)
			).toMatchObject({ code: 'invalid', field: 'reviewIntervalDays' });
		}
	});

	it('deleting a published answer through an agent needs confirmation', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(inConsole(id));
		await run('answers.update', inConsole(id), updateInput(created, { published: true }));

		const refusal = (await caught(run('answers.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal.code).toBe('confirmation_required');
		// A confirmed delete is audited as the person's, naming the agent and the
		// surface that confirmed (operations spec §Agent modes).
		const { confirmPendingAction, db } = await modules();
		const confirmed = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(confirmed.outcome).toBe('confirmed');
		const [deleted] = await events('answer.deleted', created.id);
		expect(deleted).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { confirmedVia: 'console' }
		});
	});

	// See the same case on controls: the description's slug is the one read
	// when the agent asked.
	it('a pending delete fails as stale once the answer changed, and deletes nothing', async () => {
		const { db, schema } = await modules();
		const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
		const id = await person();
		const agent = await agentOf(id);
		const created = await newAnswer(inConsole(id));
		const published = (await run(
			'answers.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminAnswer;
		const junk = `tmp-test-${randomUUID().slice(0, 8)}`;
		const renamed = (await run(
			'answers.update',
			agent,
			updateInput(published, { published: true, slug: junk })
		)) as AdminAnswer;

		const refusal = (await caught(run('answers.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(waiting).toMatchObject({
			description: `Delete the published FAQ answer ${junk}`,
			input: { id: created.id, expectedUpdatedAt: renamed.updatedAt }
		});

		await run(
			'answers.update',
			agent,
			updateInput(renamed, { published: true, slug: created.slug })
		);

		expect(
			await confirmPendingAction(db, { id: waiting!.id, staffId: id, via: 'console' })
		).toMatchObject({
			outcome: 'failed',
			error: { code: 'conflict', field: 'expectedUpdatedAt' }
		});
		expect(await run('answers.get', agent, { id: created.id })).toMatchObject({
			slug: created.slug,
			published: true
		});
		expect(await events('answer.deleted', created.id)).toHaveLength(0);
	});

	it('set_translations refuses a half-filled locale', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		expect(
			await caught(
				run('answers.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { en: { question: 'Where is data hosted?' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'answer', locale: 'en' });
	});

	it('get returns the admin shape including updatedAt; delete writes answer.deleted', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		expect(await run('answers.get', inConsole(id), { id: created.id })).toMatchObject({
			id: created.id,
			categoryId,
			published: false,
			tier: 'request',
			updatedAt: created.updatedAt
		});
		expect(await run('answers.delete', inConsole(id), { id: created.id })).toEqual({
			deleted: true
		});
		expect(await events('answer.deleted', created.id)).toHaveLength(1);
	});
});

// The console names things, it does not slug them (12 Dec 2026): an answer is
// created from its question, and every sentence about it quotes the question.
describe('an answer is named by its question', () => {
	const question = () => `Where is our data hosted ${randomUUID().slice(0, 8)}`;

	it('a create with a question and no slug makes the slug from the default-locale question', async () => {
		const id = await person();
		const name = question();
		const created = (await run('answers.create', inConsole(id), {
			categoryId,
			translations: {
				de: { question: name, answer: 'In Frankfurt.' },
				en: { question: `${name} (en)`, answer: 'In Frankfurt.' }
			}
		})) as AdminAnswer & { questions: Record<string, string> };
		answers.push(created.id);

		expect(created.slug).toBe(name.toLowerCase().replace(/ /g, '-'));
		expect(created.questions).toEqual({ de: name, en: `${name} (en)` });
		const [event] = await events('answer.created', created.id);
		expect(event?.meta).toMatchObject({ slug: created.slug, name });
	});

	it('a second answer with the same question gets the next free slug', async () => {
		const id = await person();
		const name = question();
		const input = {
			categoryId,
			translations: { de: { question: name, answer: 'In Frankfurt.' } }
		};
		const first = (await run('answers.create', inConsole(id), input)) as AdminAnswer;
		const second = (await run('answers.create', inConsole(id), input)) as AdminAnswer;
		answers.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('a create with neither a slug nor a question is invalid on slug', async () => {
		const id = await person();
		expect(await caught(run('answers.create', inConsole(id), { categoryId }))).toMatchObject({
			code: 'invalid',
			field: 'slug'
		});
	});

	it('the sentence a person confirms quotes the question, not the slug', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const name = question();
		const created = (await run('answers.create', agent, {
			categoryId,
			translations: {
				de: { question: `${name} (de)`, answer: 'In Frankfurt.' },
				en: { question: name, answer: 'In Frankfurt.' }
			}
		})) as AdminAnswer;
		answers.push(created.id);

		const refusal = (await caught(
			run('answers.update', agent, updateInput(created, { published: true }))
		)) as { pendingActionId: string };
		const { db, schema } = await modules();
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		// The caller's locale is `en` (see `run`).
		expect(pending?.description).toBe(`Publish the FAQ answer “${name}”`);
	});

	it('publishing a public-tier answer says it opens it to every visitor', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const name = question();
		const created = (await run('answers.create', agent, {
			categoryId,
			translations: { en: { question: name, answer: 'In Frankfurt.' } }
		})) as AdminAnswer;
		answers.push(created.id);

		// An unpublished answer's tier is the agent's to set without asking, so
		// the publish sentence is the one place the person learns of it.
		const moved = (await run(
			'answers.update',
			agent,
			updateInput(created, { tier: 'public' })
		)) as AdminAnswer;
		expect(moved.tier).toBe('public');

		const refusal = (await caught(
			run('answers.update', agent, updateInput(moved, { tier: 'public', published: true }))
		)) as { pendingActionId: string };
		const { db, schema } = await modules();
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(pending?.description).toBe(`Publish the FAQ answer “${name}” to every visitor`);
	});

	it('the delete event names the answer as it read', async () => {
		const id = await person();
		const name = question();
		const created = (await run('answers.create', inConsole(id), {
			categoryId,
			translations: { de: { question: name, answer: 'In Frankfurt.' } }
		})) as AdminAnswer;
		answers.push(created.id);

		await run('answers.delete', inConsole(id), { id: created.id });
		const [event] = await events('answer.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});

	describe('review and auto-send', () => {
		async function sentence(id: string) {
			const { db, schema } = await modules();
			const [pending] = await db
				.select({ description: schema.pendingAction.description })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, id));
			return pending!.description;
		}

		it("an agent's mark_reviewed waits with a sentence a person can read; a person's applies", async () => {
			const { db, confirmPendingAction } = await modules();
			const id = await person();
			const agent = await agentOf(id);
			const created = await newAnswer(inConsole(id));

			const refusal = (await caught(
				run('answers.mark_reviewed', agent, {
					id: created.id,
					expectedUpdatedAt: created.updatedAt
				})
			)) as { code: string; pendingActionId: string };
			expect(refusal.code).toBe('confirmation_required');
			expect(await sentence(refusal.pendingActionId)).toBe(
				`Mark the FAQ answer ${created.slug} as reviewed`
			);
			expect(
				((await run('answers.get', inConsole(id), { id: created.id })) as { reviewedAt: unknown })
					.reviewedAt
			).toBeNull();

			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' });
			const [event] = await events('answer.reviewed', created.id);
			expect(event!.meta).toMatchObject({ confirmedVia: 'console' });

			const before = Date.now();
			const own = (await run('answers.mark_reviewed', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: (
					(await run('answers.get', inConsole(id), { id: created.id })) as AdminAnswer
				).updatedAt
			})) as { reviewedAt: string; state: { freshness: string } };
			expect(Date.parse(own.reviewedAt)).toBeGreaterThanOrEqual(before - 1000);
			expect(own.state.freshness).toBe('fresh');
			expect(await events('answer.reviewed', created.id)).toHaveLength(2);
		});

		it('mark_reviewed with a stale version is a conflict, and nothing waits', async () => {
			const id = await person();
			const agent = await agentOf(id);
			const created = await newAnswer(inConsole(id));
			await run(
				'answers.update',
				inConsole(id),
				updateInput(created, { slug: `${created.slug}-9` })
			);
			expect(
				await caught(
					run('answers.mark_reviewed', agent, {
						id: created.id,
						expectedUpdatedAt: created.updatedAt
					})
				)
			).toMatchObject({ code: 'conflict' });
		});

		it('set_auto_send on an unpublished answer is invalid on approved', async () => {
			const id = await person();
			const created = await newAnswer(inConsole(id));
			expect(
				await caught(
					run('answers.set_auto_send', inConsole(id), {
						id: created.id,
						expectedUpdatedAt: created.updatedAt,
						approved: true
					})
				)
			).toMatchObject({ code: 'invalid', field: 'approved' });
			expect(
				await caught(
					run('answers.set_auto_send', await agentOf(id), {
						id: created.id,
						expectedUpdatedAt: created.updatedAt,
						approved: true
					})
				)
			).toMatchObject({ code: 'invalid', field: 'approved' });
		});

		it('auto-send approval and revocation wait for an agent, apply for a person, and are audited', async () => {
			const { db, confirmPendingAction } = await modules();
			const id = await person();
			const agent = await agentOf(id);
			const created = await newAnswer(inConsole(id));
			let current = (await run(
				'answers.update',
				inConsole(id),
				updateInput(created, { published: true })
			)) as AdminAnswer;

			const refusal = (await caught(
				run('answers.set_auto_send', agent, {
					id: created.id,
					expectedUpdatedAt: current.updatedAt,
					approved: true
				})
			)) as { code: string; pendingActionId: string };
			expect(refusal.code).toBe('confirmation_required');
			expect(await sentence(refusal.pendingActionId)).toBe(
				`Approve the FAQ answer ${created.slug} for sending without review`
			);
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' });
			const [approved] = await events('answer.auto_send_approved', created.id);
			expect(approved!.meta).toMatchObject({ confirmedVia: 'console' });

			current = (await run('answers.get', inConsole(id), { id: created.id })) as AdminAnswer;
			expect(
				(current as unknown as { autoSendApprovedAt: string }).autoSendApprovedAt
			).not.toBeNull();

			const revoke = (await caught(
				run('answers.set_auto_send', agent, {
					id: created.id,
					expectedUpdatedAt: current.updatedAt,
					approved: false
				})
			)) as { code: string; pendingActionId: string };
			expect(await sentence(revoke.pendingActionId)).toBe(
				`Withdraw the approval to send the FAQ answer ${created.slug} without review`
			);

			const off = (await run('answers.set_auto_send', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: current.updatedAt,
				approved: false
			})) as { autoSendApprovedAt: string | null };
			expect(off.autoSendApprovedAt).toBeNull();
			expect(await events('answer.auto_send_revoked', created.id)).toHaveLength(1);

			// Already off: nothing is written, so no second event.
			await run('answers.set_auto_send', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: (
					(await run('answers.get', inConsole(id), { id: created.id })) as AdminAnswer
				).updatedAt,
				approved: false
			});
			expect(await events('answer.auto_send_revoked', created.id)).toHaveLength(1);
		});

		type Shaped = AdminAnswer & {
			reviewIntervalDays: number | null;
			state: { autoSend: boolean; changedSinceReview: boolean };
		};

		/**
		 * Written, reviewed, then published and approved for sending without
		 * review, by a person. Reviewed before it is published, as a draft is:
		 * publishing leaves the text the review read, so the approval counts.
		 */
		async function approvedAnswer(id: string, question: string): Promise<Shaped> {
			const created = await newAnswer(inConsole(id));
			let current = (await run('answers.set_translations', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				translations: { en: { question, answer: 'Yes, everything is encrypted at rest.' } }
			})) as Shaped;
			current = (await run('answers.mark_reviewed', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: current.updatedAt
			})) as Shaped;
			current = (await run(
				'answers.update',
				inConsole(id),
				updateInput(current, { published: true })
			)) as Shaped;
			current = (await run('answers.set_auto_send', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: current.updatedAt,
				approved: true
			})) as Shaped;
			expect(current.state.autoSend).toBe(true);
			return current;
		}

		it("an agent's review interval change on an approved answer waits, alone; on an unapproved one it applies", async () => {
			const { db, confirmPendingAction } = await modules();
			const id = await person();
			const agent = await agentOf(id);
			const question = `Is data encrypted ${randomUUID()}?`;
			const current = await approvedAnswer(id, question);
			const interval = { published: true };

			// Raising it would turn an overdue review fresh, and the approval back on.
			const refusal = (await caught(
				run(
					'answers.update',
					agent,
					updateInput(current, { ...interval, reviewIntervalDays: 1095 })
				)
			)) as { code: string; pendingActionId: string };
			expect(refusal.code).toBe('confirmation_required');
			expect(await sentence(refusal.pendingActionId)).toBe(
				`Change how often the FAQ answer “${question}” must be reviewed, from every 365 days (the default) to every 1095 days. It is approved for sending without review, and that approval counts only while its review is not overdue`
			);
			const waiting = (await run('answers.get', inConsole(id), { id: current.id })) as Shaped;
			expect(waiting.reviewIntervalDays).toBeNull();

			// With anything else it is refused, not queued.
			expect(
				await caught(
					run(
						'answers.update',
						agent,
						updateInput(current, { ...interval, reviewIntervalDays: 30, ownerStaffId: id })
					)
				)
			).toMatchObject({ code: 'invalid', field: 'reviewIntervalDays' });

			const confirmed = await confirmPendingAction(db, {
				id: refusal.pendingActionId,
				staffId: id,
				via: 'console'
			});
			expect(confirmed.outcome).toBe('confirmed');
			const applied = (await run('answers.get', inConsole(id), { id: current.id })) as Shaped;
			expect(applied.reviewIntervalDays).toBe(1095);
			// Not something a reader sees: the approval still counts.
			expect(applied.state.autoSend).toBe(true);

			// Without the approval, the interval is the agent's to change.
			const revoked = (await run('answers.set_auto_send', inConsole(id), {
				id: current.id,
				expectedUpdatedAt: applied.updatedAt,
				approved: false
			})) as Shaped;
			const changed = (await run(
				'answers.update',
				agent,
				updateInput(revoked, { ...interval, reviewIntervalDays: 30 })
			)) as Shaped;
			expect(changed.reviewIntervalDays).toBe(30);
		});

		it('an approval stops counting once an agent changes the text, until a person reviews it again', async () => {
			const { db, confirmPendingAction } = await modules();
			const id = await person();
			const agent = await agentOf(id);
			const question = `Do you encrypt backups ${randomUUID()}?`;
			const approved = await approvedAnswer(id, question);
			const search = async () => {
				const [found] = (await run('answers.search', agent, {
					question,
					locale: 'en',
					publishedOnly: true
				})) as { answerId: string; state: Shaped['state'] }[];
				expect(found!.answerId).toBe(approved.id);
				return found!.state;
			};
			expect(await search()).toMatchObject({ autoSend: true, changedSinceReview: false });

			// References are not what a reader of the answer sees: nothing changes.
			const referenced = (await run('answers.set_references', agent, {
				id: approved.id,
				expectedUpdatedAt: approved.updatedAt,
				references: []
			})) as Shaped;
			expect(referenced.state.autoSend).toBe(true);

			const edited = (await run('answers.set_translations', agent, {
				id: approved.id,
				expectedUpdatedAt: referenced.updatedAt,
				translations: { en: { question, answer: 'Yes, and backups too, with keys we hold.' } }
			})) as Shaped;
			expect(edited.state).toMatchObject({ autoSend: false, changedSinceReview: true });
			expect(await search()).toMatchObject({ autoSend: false, changedSinceReview: true });
			const read = (await run('answers.get', inConsole(id), { id: approved.id })) as Shaped & {
				autoSendApprovedAt: string | null;
			};
			// The approval itself stands; it only does not count.
			expect(read.autoSendApprovedAt).not.toBeNull();
			expect(read.state.autoSend).toBe(false);

			// An agent's review waits for the person, and counts once confirmed.
			const refusal = (await caught(
				run('answers.mark_reviewed', agent, { id: approved.id, expectedUpdatedAt: read.updatedAt })
			)) as { code: string; pendingActionId: string };
			expect(refusal.code).toBe('confirmation_required');
			expect(await search()).toMatchObject({ autoSend: false });
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' });
			expect(await search()).toMatchObject({ autoSend: true, changedSinceReview: false });
		});

		it('editing the text does not move reviewedAt', async () => {
			const id = await person();
			const created = await newAnswer(inConsole(id));
			const reviewed = (await run('answers.mark_reviewed', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: created.updatedAt
			})) as AdminAnswer & { reviewedAt: string };
			const edited = (await run('answers.set_translations', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: reviewed.updatedAt,
				translations: { en: { question: 'Do you encrypt?', answer: 'Yes, at rest.' } }
			})) as { reviewedAt: string };
			expect(edited.reviewedAt).toBe(reviewed.reviewedAt);
		});

		it('state counts staff and agent outcomes, not buyer_agent, and references that still exist', async () => {
			const { db, schema } = await modules();
			const id = await person();
			const created = await newAnswer(inConsole(id));
			await run('answers.set_translations', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				translations: { de: { question: 'Frage?', answer: 'Antwort' } }
			});
			const row = (outcome: string, source: string) => ({
				answerId: created.id,
				locale: 'en',
				question: 'q',
				normalized: 'q',
				outcome,
				source
			});
			await db
				.insert(schema.answerOutcome)
				.values([
					row('accepted', 'staff'),
					row('accepted', 'agent'),
					row('edited', 'staff'),
					row('rejected_answer', 'staff'),
					row('rejected_match', 'staff'),
					row('rejected_answer', 'buyer_agent')
				]);
			// One reference to a control this test creates, one to nothing.
			const [group] = await db
				.insert(schema.controlGroup)
				.values({ slug: `ops-answers-group-${randomUUID().slice(0, 8)}` })
				.returning({ id: schema.controlGroup.id });
			const [control] = await db
				.insert(schema.control)
				.values({ slug: `ops-answers-control-${randomUUID().slice(0, 8)}`, groupId: group!.id })
				.returning({ id: schema.control.id });
			try {
				await db.insert(schema.answerReference).values({
					answerId: created.id,
					kind: 'control',
					targetId: control!.id
				});
				await db
					.insert(schema.answerReference)
					.values({ answerId: created.id, kind: 'document', targetId: randomUUID() });

				const shape = (await run('answers.get', inConsole(id), { id: created.id })) as {
					state: { accepted: number; offered: number; references: number; detail: string };
				};
				expect(shape.state).toMatchObject({
					accepted: 2,
					offered: 4,
					references: 1,
					detail: 'thin'
				});
			} finally {
				// The control goes with its group; its reference row stays, dangling.
				await db.delete(schema.controlGroup).where(eq(schema.controlGroup.id, group!.id));
			}
		});
	});
});

// Order is the list's, not the answer's (console editor spec): one call writes
// a category's whole order, and no answer's version moves with it.
describe('answers.reorder', () => {
	type Row = AdminAnswer & { categoryId: string };

	async function categoryOf(actor: Actor, questions: string[]) {
		const { db } = await modules();
		const category = await insertAnswerCategory(db, 'ops-reorder', { names: { en: 'Access' } });
		categories.push(category);
		const rows: Row[] = [];
		for (const question of questions) {
			rows.push(
				(await run('answers.create', actor, {
					categoryId: category,
					translations: { en: { question, answer: `${question} answered.` } }
				})) as Row
			);
		}
		return { category, rows };
	}

	async function read(actor: Actor, ids: string[]) {
		return Promise.all(ids.map((id) => run('answers.get', actor, { id }) as Promise<Row>));
	}

	async function positionsOf(id: string, ids: string[]) {
		return (await read(inConsole(id), ids)).map((row) => row.position);
	}

	it('a new answer goes after every other in its category, whatever other categories hold', async () => {
		const id = await person();
		await categoryOf(inConsole(id), ['X', 'Y', 'Z', 'W']);
		const { rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		expect(
			await positionsOf(
				id,
				rows.map((row) => row.id)
			)
		).toEqual([0, 1, 2]);
	});

	it('an import puts its answers after the category last, in the order of the sheet', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const { category, rows } = await categoryOf(inConsole(id), ['X', 'Y']);
		const suffix = randomUUID().slice(0, 8);
		await run('answers.import', inConsole(id), {
			categoryId: category,
			locale: 'en',
			dryRun: false,
			rows: [3, 1, 2].map((n) => ({
				row: n,
				question: `Imported ${n} ${suffix}?`,
				answer: `Answer ${n}.`
			}))
		});
		const placed = await db
			.select({ question: schema.answerTranslation.question, position: schema.answer.position })
			.from(schema.answer)
			.innerJoin(schema.answerTranslation, eq(schema.answerTranslation.answerId, schema.answer.id))
			.where(eq(schema.answer.categoryId, category))
			.orderBy(schema.answer.position);
		expect(placed.map((row) => [row.question, row.position])).toEqual([
			['X', rows[0]!.position],
			['Y', rows[1]!.position],
			[`Imported 3 ${suffix}?`, 2],
			[`Imported 1 ${suffix}?`, 3],
			[`Imported 2 ${suffix}?`, 4]
		]);
	});

	it('an answer moved to another category goes after every answer there', async () => {
		const id = await person();
		const { category: target } = await categoryOf(inConsole(id), ['X', 'Y']);
		const { rows } = await categoryOf(inConsole(id), ['A']);
		const moved = (await run(
			'answers.update',
			inConsole(id),
			updateInput(rows[0]!, { categoryId: target })
		)) as Row;
		expect(moved).toMatchObject({ categoryId: target, position: 2 });
	});

	it('reorder writes the order and leaves every version alone', async () => {
		const id = await person();
		const { category, rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		const [a, b, c] = rows;

		await run('answers.reorder', inConsole(id), {
			categoryId: category,
			ids: [c!.id, a!.id, b!.id]
		});

		const [a2, b2, c2] = await read(inConsole(id), [a!.id, b!.id, c!.id]);
		expect([c2!.position, a2!.position, b2!.position]).toEqual([0, 1, 2]);
		expect([a2!.updatedAt, b2!.updatedAt, c2!.updatedAt]).toEqual([
			a!.updatedAt,
			b!.updatedAt,
			c!.updatedAt
		]);
		const [event] = await events('answer.reordered', category);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'answer_category',
			meta: { name: 'Access', ids: [c!.id, a!.id, b!.id] }
		});
	});

	it('reorder refuses a list that is not exactly the category answers', async () => {
		const id = await person();
		const { category, rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		const { rows: others } = await categoryOf(inConsole(id), ['X']);
		const [a, b, c] = rows.map((row) => row.id);
		const before = await positionsOf(id, [a!, b!, c!]);

		for (const ids of [
			[c, a],
			[c, a, b, others[0]!.id],
			[c, a, a, b]
		]) {
			expect(
				await caught(run('answers.reorder', inConsole(id), { categoryId: category, ids })),
				JSON.stringify(ids)
			).toMatchObject({ code: 'precondition', field: 'ids' });
		}
		expect(await positionsOf(id, [a!, b!, c!])).toEqual(before);
		expect(await events('answer.reordered', category)).toEqual([]);
	});

	it('a category that does not exist is not found', async () => {
		const id = await person();
		expect(
			await caught(run('answers.reorder', inConsole(id), { categoryId: randomUUID(), ids: [] }))
		).toMatchObject({ code: 'not_found' });
	});

	/** A category of A, B, C with A published, and answers under review. */
	async function reviewedCategory(id: string) {
		const { db } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const { category, rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
		await run('answers.update', inConsole(id), {
			...updateInput(rows[0]!, { categoryId: category }),
			published: true
		});
		await setReviewedTypes(db, ['answers']);
		return { category, ids: rows.map((row) => row.id) };
	}

	it('an agent reorder is allowed, and waits when answers are under review and a published answer moves', async () => {
		const { db, schema } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { category, rows } = await categoryOf(inConsole(id), ['A', 'B', 'C']);
			const [a, b, c] = rows.map((row) => row.id);
			// Review off: the agent reorders at once.
			await run('answers.reorder', agent, { categoryId: category, ids: [b, a, c] });
			expect(await events('answer.reordered', category)).toHaveLength(1);

			const [current] = await read(inConsole(id), [a!]);
			await run('answers.update', inConsole(id), {
				...updateInput(current!, { categoryId: category }),
				published: true
			});
			await setReviewedTypes(db, ['answers']);
			const refusal = (await caught(
				run('answers.reorder', agent, { categoryId: category, ids: [c, b, a] })
			)) as { code: string; pendingActionId: string };
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			const [waiting] = await db
				.select({ description: schema.pendingAction.description })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.description).toBe(
				'Reorder the FAQ answers of category \u201cAccess\u201d: \u201cC\u201d, \u201cB\u201d, \u201cA\u201d'
			);
			expect(await events('answer.reordered', category)).toHaveLength(1);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	// A list that can never apply is refused when the agent sends it, never
	// queued for a person to confirm a sentence about ids the category lacks.
	it("under review, an agent's list that is not the category's answers is refused at once, and nothing waits", async () => {
		const { db, schema } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { category, ids } = await reviewedCategory(id);
			const [a, b, c] = ids as [string, string, string];
			for (const wrong of [
				[c, a],
				[c, b, a, randomUUID()],
				[c, b, a, a]
			]) {
				expect(
					await caught(run('answers.reorder', agent, { categoryId: category, ids: wrong })),
					JSON.stringify(wrong)
				).toMatchObject({ code: 'precondition', field: 'ids' });
			}
			expect(
				await db
					.select()
					.from(schema.pendingAction)
					.where(eq(schema.pendingAction.grantId, agent.via.grantId))
			).toEqual([]);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('under review, a reorder that moves only unpublished answers runs at once', async () => {
		const { db } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { category, ids } = await reviewedCategory(id);
			const [a, b, c] = ids;
			await run('answers.reorder', agent, { categoryId: category, ids: [a, c, b] });
			expect(await positionsOf(id, [a!, c!, b!])).toEqual([0, 1, 2]);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('a confirmed pending reorder applies, and its event carries the confirmation', async () => {
		const { db, confirmPendingAction } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { category, ids } = await reviewedCategory(id);
			const [a, b, c] = ids;
			const refusal = (await caught(
				run('answers.reorder', agent, { categoryId: category, ids: [c, b, a] })
			)) as { pendingActionId: string };

			expect(
				await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
			).toEqual({ outcome: 'confirmed' });
			expect(await positionsOf(id, [c!, b!, a!])).toEqual([0, 1, 2]);
			const [event] = await events('answer.reordered', category);
			expect(event?.meta).toEqual({
				name: 'Access',
				ids: [c, b, a],
				confirmedVia: 'console',
				confirmedBy: id,
				pendingActionId: refusal.pendingActionId
			});
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('a pending reorder confirmed after a person reordered the category fails as a conflict', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { category, ids } = await reviewedCategory(id);
			const [a, b, c] = ids;
			const refusal = (await caught(
				run('answers.reorder', agent, { categoryId: category, ids: [c, b, a] })
			)) as { pendingActionId: string };
			const [waiting] = await db
				.select({ input: schema.pendingAction.input })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.input).toMatchObject({ expectedOrder: [a, b, c] });

			// The person orders the category otherwise in the console meanwhile.
			await run('answers.reorder', inConsole(id), { categoryId: category, ids: [b, a, c] });

			expect(
				await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
			).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedOrder' } });
			expect(await positionsOf(id, [b!, a!, c!])).toEqual([0, 1, 2]);
			expect(await events('answer.reordered', category)).toHaveLength(1);

			// An agent that sends the order it read before that change is refused
			// at once, and nothing waits.
			expect(
				await caught(
					run('answers.reorder', agent, {
						categoryId: category,
						ids: [c, b, a],
						expectedOrder: [a, b, c]
					})
				)
			).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		} finally {
			await setReviewedTypes(db, []);
		}
	});
});
