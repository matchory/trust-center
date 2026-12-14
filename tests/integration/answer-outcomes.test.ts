import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeQuestion } from '../../src/lib/answers/normalize';
import { insertAnswerCategory } from '../helpers/answers';
import { seedStaff } from '../setup/fixtures';

/**
 * What an agent reports back after filling a questionnaire: which answers it
 * used, changed or rejected, and which questions nothing answered. Gaps have no
 * answer to cascade from, so every gap this file creates is removed by its
 * normalised text, which carries this file's own token.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'answer-outcomes-'))
	});
	const { db } = await modules();
	categoryId = await insertAnswerCategory(db, 'answer-outcomes');
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { searchLibrary } = await import('../../src/lib/server/content/answer-library');
	const { answerStates } = await import('../../src/lib/server/content/answers');
	return { db: getDb(), schema, getOperation, runOperation, searchLibrary, answerStates };
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const answers: string[] = [];
const gapTexts: string[] = [];
let categoryId: string;

const run_ = randomUUID().replace(/-/g, '').slice(0, 10);
/** A word no other row in the database contains. */
const token = (name: string) => `${name}${run_}`;
/** A question of this file's own; its normalised text is registered for cleanup. */
function ask(text: string) {
	const question = `${text} ${run_}?`;
	gapTexts.push(normalizeQuestion(question));
	return question;
}

afterAll(async () => {
	const { db, schema } = await modules();
	if (gapTexts.length > 0) {
		await db.delete(schema.answerGap).where(inArray(schema.answerGap.normalized, gapTexts));
	}
	if (answers.length > 0) await db.delete(schema.answer).where(inArray(schema.answer.id, answers));
	await db.delete(schema.answerCategory).where(eq(schema.answerCategory.id, categoryId));
	if (grants.length > 0) {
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

async function run(name: string, actor: Actor, input: unknown, locale = 'en') {
	const { getOperation, runOperation } = await modules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor, input, { locale });
}

async function caught(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error('expected a refusal');
}

async function newAnswer(published = true): Promise<string> {
	const { db, schema } = await modules();
	const [row] = await db
		.insert(schema.answer)
		.values({ slug: `outcome-${randomUUID().slice(0, 12)}`, categoryId, published })
		.returning({ id: schema.answer.id });
	answers.push(row!.id);
	await db.insert(schema.answerTranslation).values({
		answerId: row!.id,
		locale: 'en',
		question: `Is ${token('canon')} encrypted?`,
		answer: `Everything is encrypted ${token('body')}.`
	});
	return row!.id;
}

async function variantsOf(answerId: string) {
	const { db, schema } = await modules();
	return db.select().from(schema.answerVariant).where(eq(schema.answerVariant.answerId, answerId));
}

async function gapsOf(normalized: string) {
	const { db, schema } = await modules();
	return db.select().from(schema.answerGap).where(eq(schema.answerGap.normalized, normalized));
}

describe('answers.record_outcome', () => {
	it('an accepted outcome for a new phrasing creates one variant and clears the gap', async () => {
		const id = await person();
		const answerId = await newAnswer();
		const question = ask('How do you protect stored data');
		await run('answers.report_gap', inConsole(id), { locale: 'en', question });
		expect(await gapsOf(normalizeQuestion(question))).toHaveLength(1);

		await run('answers.record_outcome', inConsole(id), {
			answerId,
			locale: 'en',
			question,
			outcome: 'accepted'
		});

		const variants = await variantsOf(answerId);
		expect(variants).toHaveLength(1);
		expect(variants[0]).toMatchObject({ question, source: 'staff', locale: 'en' });
		expect(await gapsOf(normalizeQuestion(question))).toHaveLength(0);

		// The same phrasing again is one more outcome and no second variant.
		await run('answers.record_outcome', inConsole(id), {
			answerId,
			locale: 'en',
			question: question.toUpperCase().replace('?', ''),
			outcome: 'edited'
		});
		expect(await variantsOf(answerId)).toHaveLength(1);
		const { db, schema } = await modules();
		const outcomes = await db
			.select()
			.from(schema.answerOutcome)
			.where(eq(schema.answerOutcome.answerId, answerId));
		expect(outcomes.map((row) => row.outcome).sort()).toEqual(['accepted', 'edited']);
		expect(outcomes[0]).toMatchObject({ source: 'staff', staffUserId: id });
	});

	it('records an agent as the source of the outcome and of its variant', async () => {
		const id = await person();
		const answerId = await newAnswer();
		const question = ask('Where is customer data kept');

		await run('answers.record_outcome', await agentOf(id), {
			answerId,
			locale: 'en',
			question,
			outcome: 'accepted'
		});

		const { db, schema } = await modules();
		const [outcome] = await db
			.select()
			.from(schema.answerOutcome)
			.where(eq(schema.answerOutcome.answerId, answerId));
		expect(outcome).toMatchObject({ source: 'agent', staffUserId: id });
		expect((await variantsOf(answerId))[0]).toMatchObject({ source: 'agent' });
	});

	it('creates no variant for the canonical question', async () => {
		const id = await person();
		const answerId = await newAnswer();

		await run('answers.record_outcome', inConsole(id), {
			answerId,
			locale: 'en',
			question: `is ${token('canon')} ENCRYPTED`,
			outcome: 'accepted'
		});

		expect(await variantsOf(answerId)).toHaveLength(0);
	});

	/** Searches for `question` in English and says whether `answerId` is among the results. */
	async function found(answerId: string, question: string) {
		const { db, searchLibrary } = await modules();
		const rows = await searchLibrary(db, {
			question,
			locale: 'en',
			defaultLocale: 'de',
			limit: 20,
			publishedOnly: false
		});
		return rows.some((row) => row.answerId === answerId);
	}

	it("rejected_match removes an agent's variant, and search then leaves the pair out", async () => {
		const agent = await agentOf(await person());
		const answerId = await newAnswer();
		const question = ask('Do you wrap backups');
		await run('answers.record_outcome', agent, {
			answerId,
			locale: 'en',
			question,
			outcome: 'accepted'
		});
		expect(await found(answerId, question)).toBe(true);

		await run('answers.record_outcome', agent, {
			answerId,
			locale: 'en',
			question,
			outcome: 'rejected_match'
		});

		expect(await variantsOf(answerId)).toHaveLength(0);
		expect(await found(answerId, question)).toBe(false);
	});

	it('rejected_match keeps a staff variant, and search still leaves the pair out', async () => {
		const id = await person();
		const answerId = await newAnswer();
		const question = ask('Do you shred old disks');
		await run('answers.add_variant', inConsole(id), { id: answerId, locale: 'en', question });

		await run('answers.record_outcome', await agentOf(id), {
			answerId,
			locale: 'en',
			question,
			outcome: 'rejected_match'
		});

		const variants = await variantsOf(answerId);
		expect(variants).toHaveLength(1);
		expect(variants[0]!.source).toBe('staff');
		expect(await found(answerId, question)).toBe(false);
	});

	it('a later accepted outcome brings a rejected answer back for that question', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const answerId = await newAnswer();
		const question = ask('Do you rotate tapes');
		await run('answers.record_outcome', agent, {
			answerId,
			locale: 'en',
			question,
			outcome: 'rejected_match'
		});
		expect(await found(answerId, question)).toBe(false);

		await run('answers.record_outcome', inConsole(id), {
			answerId,
			locale: 'en',
			question,
			outcome: 'accepted'
		});
		expect(await found(answerId, question)).toBe(true);
	});

	it('a staff variant added after the rejection brings the answer back', async () => {
		const id = await person();
		const answerId = await newAnswer();
		const question = ask('Do you vault keys');
		await run('answers.record_outcome', await agentOf(id), {
			answerId,
			locale: 'en',
			question,
			outcome: 'rejected_match'
		});
		expect(await found(answerId, question)).toBe(false);

		await run('answers.add_variant', inConsole(id), { id: answerId, locale: 'en', question });
		expect(await found(answerId, question)).toBe(true);
	});

	it('at 200 variants add_variant is refused and an outcome keeps no phrasing', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const answerId = await newAnswer();
		await db.insert(schema.answerVariant).values(
			Array.from({ length: 200 }, (_, i) => ({
				answerId,
				locale: 'en',
				question: `Filler ${i}`,
				normalized: `filler ${i}`,
				source: 'staff'
			}))
		);

		expect(
			await caught(
				run('answers.add_variant', inConsole(id), {
					id: answerId,
					locale: 'en',
					question: ask('One too many')
				})
			)
		).toMatchObject({ code: 'invalid', field: 'question' });

		const question = ask('Still counted');
		const result = (await run('answers.record_outcome', inConsole(id), {
			answerId,
			locale: 'en',
			question,
			outcome: 'accepted'
		})) as { id: string; variantAdded: boolean };
		expect(result.variantAdded).toBe(false);
		const [row] = await db
			.select()
			.from(schema.answerOutcome)
			.where(eq(schema.answerOutcome.id, result.id));
		expect(row?.outcome).toBe('accepted');
		expect(await variantsOf(answerId)).toHaveLength(200);
	});

	it('variants added at once one below the cap cannot together pass it', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const answerId = await newAnswer();
		await db.insert(schema.answerVariant).values(
			Array.from({ length: 199 }, (_, i) => ({
				answerId,
				locale: 'en',
				question: `Filler ${i}`,
				normalized: `filler ${i}`,
				source: 'staff'
			}))
		);

		const settled = await Promise.allSettled(
			['First of two', 'Second of two', 'Third of two'].map((text) =>
				run('answers.add_variant', inConsole(id), {
					id: answerId,
					locale: 'en',
					question: ask(text)
				})
			)
		);
		expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
		expect(await variantsOf(answerId)).toHaveLength(200);
	});

	it('rejected_answer lowers acceptance, rejected_match does not, buyer_agent counts for neither', async () => {
		const id = await person();
		const answerId = await newAnswer();
		const { db, schema, answerStates } = await modules();
		const state = async () => (await answerStates(db, [answerId], 'de')).get(answerId)!;
		const outcome = (outcome: string, question: string) =>
			run('answers.record_outcome', inConsole(id), {
				answerId,
				locale: 'en',
				question,
				outcome
			});

		await outcome('accepted', ask('Counted one'));
		await outcome('accepted', ask('Counted two'));
		expect(await state()).toMatchObject({ accepted: 2, offered: 2 });

		await outcome('rejected_match', ask('Not even this question'));
		expect(await state()).toMatchObject({ accepted: 2, offered: 2 });

		await outcome('rejected_answer', ask('Counted three'));
		expect(await state()).toMatchObject({ accepted: 2, offered: 3 });

		await db.insert(schema.answerOutcome).values({
			answerId,
			locale: 'en',
			question: 'from a buyer',
			normalized: 'from a buyer',
			outcome: 'rejected_answer',
			source: 'buyer_agent'
		});
		expect(await state()).toMatchObject({ accepted: 2, offered: 3 });
	});

	it('refuses an answer that does not exist, and a locale that is not enabled', async () => {
		const id = await person();
		const answerId = await newAnswer();
		const missing = await caught(
			run('answers.record_outcome', inConsole(id), {
				answerId: randomUUID(),
				locale: 'en',
				question: ask('Nobody home'),
				outcome: 'accepted'
			})
		);
		expect(missing).toMatchObject({ code: 'invalid' });
		const locale = await caught(
			run('answers.record_outcome', inConsole(id), {
				answerId,
				locale: 'xx',
				question: ask('Nowhere'),
				outcome: 'accepted'
			})
		);
		expect(locale).toMatchObject({ code: 'invalid' });
	});

	it('writes no audit event', async () => {
		const id = await person();
		const answerId = await newAnswer();
		await run('answers.record_outcome', inConsole(id), {
			answerId,
			locale: 'en',
			question: ask('Quietly'),
			outcome: 'accepted'
		});
		const { db, schema } = await modules();
		const events = await db
			.select()
			.from(schema.auditEvent)
			.where(and(eq(schema.auditEvent.subjectId, answerId)));
		expect(events).toEqual([]);
	});
});

describe('gaps', () => {
	it('reports one row per question, counting each asking, however it was spelled', async () => {
		const id = await person();
		const question = ask('Do you have a unicorn policy');
		await run('answers.report_gap', inConsole(id), { locale: 'en', question });
		await run('answers.report_gap', await agentOf(id), {
			locale: 'en',
			question: question.toUpperCase().replace('?', '')
		});

		const rows = await gapsOf(normalizeQuestion(question));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ count: 2, question });
		expect(rows[0]!.lastAt.getTime()).toBeGreaterThanOrEqual(rows[0]!.firstAt.getTime());
	});

	it('lists by count, then recency, and dismisses one', async () => {
		const id = await person();
		const once = ask('Asked once');
		const twice = ask('Asked twice');
		await run('answers.report_gap', inConsole(id), { locale: 'en', question: once });
		await run('answers.report_gap', inConsole(id), { locale: 'en', question: twice });
		await run('answers.report_gap', inConsole(id), { locale: 'en', question: twice });

		type Gap = { id: string; question: string; count: number };
		const listed = (await run('answers.list_gaps', inConsole(id), {})) as Gap[];
		const ours = listed.filter((gap) => gap.question === once || gap.question === twice);
		expect(ours.map((gap) => gap.question)).toEqual([twice, once]);

		await run('answers.dismiss_gap', inConsole(id), { id: ours[0]!.id });
		expect(await gapsOf(normalizeQuestion(twice))).toHaveLength(0);
		const again = await caught(run('answers.dismiss_gap', inConsole(id), { id: ours[0]!.id }));
		expect(again).toMatchObject({ code: 'not_found' });
	});
});
