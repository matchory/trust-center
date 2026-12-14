import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertAnswerCategory } from '../helpers/answers';
import { seedStaff } from '../setup/fixtures';

/**
 * The answer library's variants, references and framework mappings. None of
 * them changes what a visitor sees, so an agent may do all of them.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-answer-library-'))
	});
	const { db } = await modules();
	categoryId = await insertAnswerCategory(db, 'ops-answer-library');
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	return { db: getDb(), schema, getOperation, runOperation };
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const answers: string[] = [];
const groups: string[] = [];
const docCategories: string[] = [];
const certifications: string[] = [];
let categoryId: string;

afterAll(async () => {
	const { db, schema } = await modules();
	if (answers.length > 0) await db.delete(schema.answer).where(inArray(schema.answer.id, answers));
	if (categoryId) {
		await db.delete(schema.answerCategory).where(eq(schema.answerCategory.id, categoryId));
	}
	if (groups.length > 0) {
		await db.delete(schema.controlGroup).where(inArray(schema.controlGroup.id, groups));
	}
	if (docCategories.length > 0) {
		await db
			.delete(schema.documentCategory)
			.where(inArray(schema.documentCategory.id, docCategories));
	}
	if (certifications.length > 0) {
		await db.delete(schema.certification).where(inArray(schema.certification.id, certifications));
	}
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

type Shape = {
	id: string;
	updatedAt: string;
	variants: { id: string; locale: string; question: string; source: string }[];
	references: { kind: string; targetId: string; label: string }[];
	frameworkRefs: { framework: string; ref: string }[];
	state: { references: number };
};

async function newAnswer(actor: Actor): Promise<Shape> {
	const created = (await run('answers.create', actor, {
		slug: `ops-lib-${randomUUID().slice(0, 8)}`,
		categoryId,
		translations: { en: { question: 'Do you encrypt?', answer: 'Yes, at rest.' } }
	})) as Shape;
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

/** A control, a document and a certification of this file's own, each named. */
async function targets() {
	const { db, schema } = await modules();
	const tag = randomUUID().slice(0, 8);
	const [group] = await db
		.insert(schema.controlGroup)
		.values({ slug: `ops-lib-group-${tag}` })
		.returning({ id: schema.controlGroup.id });
	groups.push(group!.id);
	const [control] = await db
		.insert(schema.control)
		.values({ slug: `ops-lib-control-${tag}`, groupId: group!.id })
		.returning({ id: schema.control.id });
	await db
		.insert(schema.controlTranslation)
		.values({ controlId: control!.id, locale: 'en', title: `Encryption at rest ${tag}` });
	const [category] = await db
		.insert(schema.documentCategory)
		.values({ slug: `ops-lib-cat-${tag}` })
		.returning({ id: schema.documentCategory.id });
	docCategories.push(category!.id);
	const [document] = await db
		.insert(schema.document)
		.values({ slug: `ops-lib-doc-${tag}`, categoryId: category!.id })
		.returning({ id: schema.document.id });
	await db
		.insert(schema.documentTranslation)
		.values({ documentId: document!.id, locale: 'en', title: `Security whitepaper ${tag}` });
	const [certification] = await db
		.insert(schema.certification)
		.values({ slug: `ops-lib-cert-${tag}`, framework: `ISO 27001 ${tag}` })
		.returning({ id: schema.certification.id });
	certifications.push(certification!.id);
	return { tag, control: control!.id, document: document!.id, certification: certification!.id };
}

describe('answer variants', () => {
	it('add stores the normalised question and the source by who asked', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));

		await run('answers.add_variant', inConsole(id), {
			id: created.id,
			locale: 'en',
			question: '  Is data ENCRYPTED at rest? '
		});
		await run('answers.add_variant', await agentOf(id), {
			id: created.id,
			locale: 'en',
			question: 'How do you protect stored data?'
		});

		const { db, schema } = await modules();
		const rows = await db
			.select()
			.from(schema.answerVariant)
			.where(eq(schema.answerVariant.answerId, created.id));
		expect(rows.map((row) => [row.source, row.normalized]).sort()).toEqual([
			['agent', 'how do you protect stored data'],
			['staff', 'is data encrypted at rest']
		]);
		const shape = (await run('answers.get', inConsole(id), { id: created.id })) as Shape;
		expect(shape.variants).toHaveLength(2);
		expect(shape.variants.map((variant) => variant.source).sort()).toEqual(['agent', 'staff']);
		const [event] = await events('answer.variant_added', created.id);
		expect(event).toMatchObject({ actorId: id, meta: { locale: 'en' } });
		expect(Object.keys(event!.meta as object).sort()).toEqual(['locale', 'name']);
	});

	it('a question that normalises to an existing one is invalid on question', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		const input = { id: created.id, locale: 'en', question: 'Do you encrypt data?' };
		await run('answers.add_variant', inConsole(id), input);

		expect(
			await caught(
				run('answers.add_variant', inConsole(id), { ...input, question: 'do you ENCRYPT data' })
			)
		).toMatchObject({ code: 'invalid', field: 'question', detail: 'duplicate' });
		// Another locale is another variant.
		await run('answers.add_variant', inConsole(id), { ...input, locale: 'de' });
	});

	it('a locale this deployment does not enable is invalid on locale', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		expect(
			await caught(
				run('answers.add_variant', inConsole(id), {
					id: created.id,
					locale: 'fr',
					question: 'Qui?'
				})
			)
		).toMatchObject({ code: 'invalid', locale: 'fr' });
	});

	it("delete removes one variant and says so, and not another answer's", async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		const other = await newAnswer(inConsole(id));
		const added = (await run('answers.add_variant', inConsole(id), {
			id: created.id,
			locale: 'en',
			question: 'Is it encrypted?'
		})) as Shape;
		const variantId = added.variants[0]!.id;

		expect(
			await caught(run('answers.delete_variant', inConsole(id), { id: other.id, variantId }))
		).toMatchObject({ code: 'not_found' });
		await run('answers.delete_variant', inConsole(id), { id: created.id, variantId });

		const shape = (await run('answers.get', inConsole(id), { id: created.id })) as Shape;
		expect(shape.variants).toEqual([]);
		const [event] = await events('answer.variant_deleted', created.id);
		expect(event).toMatchObject({ meta: { locale: 'en' } });
	});
});

describe('answer references', () => {
	it('set replaces the set, names each target, and state counts the real control', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		const t = await targets();

		const first = (await run('answers.set_references', await agentOf(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			references: [
				{ kind: 'control', targetId: t.control },
				{ kind: 'document', targetId: t.document },
				{ kind: 'certification', targetId: t.certification }
			]
		})) as Shape;
		expect(first.references).toEqual(
			expect.arrayContaining([
				{ kind: 'control', targetId: t.control, label: `Encryption at rest ${t.tag}` },
				{ kind: 'document', targetId: t.document, label: `Security whitepaper ${t.tag}` },
				{ kind: 'certification', targetId: t.certification, label: `ISO 27001 ${t.tag}` }
			])
		);
		expect(first.references).toHaveLength(3);
		expect(first.state.references).toBe(3);

		const second = (await run('answers.set_references', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: first.updatedAt,
			references: [{ kind: 'control', targetId: t.control }]
		})) as Shape;
		expect(second.references).toHaveLength(1);
		expect(second.state.references).toBe(1);
		const [event] = await events('answer.references_set', created.id);
		expect(event).toBeDefined();
		const all = await events('answer.references_set', created.id);
		expect(all.map((row) => (row.meta as { count: number }).count).sort()).toEqual([1, 3]);
	});

	it('a target that does not exist is invalid on references', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		expect(
			await caught(
				run('answers.set_references', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					references: [{ kind: 'control', targetId: randomUUID() }]
				})
			)
		).toMatchObject({ code: 'invalid', field: 'references' });
	});

	it('refuses a stale version and more than twenty references', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		await run('answers.set_references', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			references: []
		});
		expect(
			await caught(
				run('answers.set_references', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					references: []
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(
			await caught(
				run('answers.set_references', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					references: Array.from({ length: 21 }, () => ({
						kind: 'control',
						targetId: randomUUID()
					}))
				})
			)
		).toMatchObject({ code: 'invalid' });
	});

	it('a reference to a control deleted afterwards disappears from the admin shape', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const created = await newAnswer(inConsole(id));
		const t = await targets();
		await run('answers.set_references', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			references: [
				{ kind: 'control', targetId: t.control },
				{ kind: 'document', targetId: t.document }
			]
		});
		await db.delete(schema.control).where(eq(schema.control.id, t.control));

		const shape = (await run('answers.get', inConsole(id), { id: created.id })) as Shape;
		expect(shape.references.map((reference) => reference.kind)).toEqual(['document']);
		expect(shape.state.references).toBe(1);
	});

	it("names a target in the reader's locale, else the default locale's", async () => {
		const { db, schema } = await modules();
		const id = await person();
		const created = await newAnswer(inConsole(id));
		const t = await targets();
		await db
			.insert(schema.controlTranslation)
			.values({ controlId: t.control, locale: 'de', title: 'Verschlüsselung' });
		await run('answers.set_references', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			references: [{ kind: 'control', targetId: t.control }]
		});
		const de = (await run('answers.get', inConsole(id), { id: created.id }, 'de')) as Shape;
		expect(de.references[0]!.label).toBe('Verschlüsselung');
		const en = (await run('answers.get', inConsole(id), { id: created.id }, 'en')) as Shape;
		expect(en.references[0]!.label).toBe(`Encryption at rest ${t.tag}`);
	});
});

describe('answer framework mappings', () => {
	it('set replaces the set', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		const first = (await run('answers.set_framework_refs', await agentOf(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			refs: [
				{ framework: 'caiq-v4', ref: 'EKM-01' },
				{ framework: 'hecvat', ref: 'DATA-04.1' }
			]
		})) as Shape;
		expect(first.frameworkRefs).toEqual(
			expect.arrayContaining([
				{ framework: 'caiq-v4', ref: 'EKM-01' },
				{ framework: 'hecvat', ref: 'DATA-04.1' }
			])
		);
		const second = (await run('answers.set_framework_refs', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: first.updatedAt,
			// One kept, one dropped; keeping its own ref is not a duplicate.
			refs: [{ framework: 'caiq-v4', ref: 'EKM-01' }]
		})) as Shape;
		expect(second.frameworkRefs).toEqual([{ framework: 'caiq-v4', ref: 'EKM-01' }]);
		const all = await events('answer.framework_refs_set', created.id);
		expect(all.map((row) => (row.meta as { count: number }).count).sort()).toEqual([1, 2]);
	});

	it('a ref already mapped to another answer is invalid on refs', async () => {
		const id = await person();
		const one = await newAnswer(inConsole(id));
		const two = await newAnswer(inConsole(id));
		await run('answers.set_framework_refs', inConsole(id), {
			id: one.id,
			expectedUpdatedAt: one.updatedAt,
			refs: [{ framework: 'hecvat', ref: 'APPL-12' }]
		});
		const before = (await run('answers.set_framework_refs', inConsole(id), {
			id: two.id,
			expectedUpdatedAt: two.updatedAt,
			refs: [{ framework: 'caiq-v4', ref: 'IAM-02' }]
		})) as Shape;
		expect(
			await caught(
				run('answers.set_framework_refs', inConsole(id), {
					id: two.id,
					expectedUpdatedAt: before.updatedAt,
					refs: [{ framework: 'hecvat', ref: 'APPL-12' }]
				})
			)
		).toMatchObject({ code: 'invalid', field: 'refs', detail: 'duplicate' });

		// Refused whole: the holder keeps its ref, and the replace took nothing
		// from the answer it was meant for.
		const refsOf = async (answerId: string) =>
			((await run('answers.get', inConsole(id), { id: answerId })) as Shape).frameworkRefs;
		expect(await refsOf(one.id)).toEqual([{ framework: 'hecvat', ref: 'APPL-12' }]);
		expect(await refsOf(two.id)).toEqual([{ framework: 'caiq-v4', ref: 'IAM-02' }]);
	});

	it('refuses a ref that is not a framework question number, and an unknown framework', async () => {
		const id = await person();
		const created = await newAnswer(inConsole(id));
		for (const refs of [
			[{ framework: 'caiq-v4', ref: 'not a ref' }],
			[{ framework: 'caiq-v4', ref: 'EKM-1' }],
			[{ framework: 'sig', ref: 'EKM-01' }]
		]) {
			expect(
				await caught(
					run('answers.set_framework_refs', inConsole(id), {
						id: created.id,
						expectedUpdatedAt: created.updatedAt,
						refs
					})
				)
			).toMatchObject({ code: 'invalid' });
		}
	});
});
