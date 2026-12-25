import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-review-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	const review = await import('../../src/lib/server/ops/review');
	const store = await import('../../src/lib/server/service-principals/store');
	return {
		db: getDb(),
		schema,
		getOperation,
		runOperation,
		confirmPendingAction,
		review,
		store
	};
}

const created = new Map<string, string[]>();
const track = (table: string, id: string) => {
	created.set(table, [...(created.get(table) ?? []), id]);
};
let staffId: string;

beforeAll(async () => {
	const { db, schema } = await modules();
	staffId = await seedStaff(db);
	await db.update(schema.staffUser).set({ role: 'admin' }).where(eq(schema.staffUser.id, staffId));
});

afterEach(async () => {
	const { db, review } = await modules();
	await review.setReviewedTypes(db, []);
});

afterAll(async () => {
	const { db, schema } = await modules();
	const drop = async (name: string, table: PgTable & { id: never }, column = table.id) => {
		const ids = created.get(name) ?? [];
		if (ids.length > 0) await db.delete(table).where(inArray(column, ids));
	};
	await db.delete(schema.setting).where(eq(schema.setting.key, 'agents.review'));
	await drop('answer', schema.answer as never);
	await drop('answerCategory', schema.answerCategory as never);
	await drop('control', schema.control as never);
	await drop('controlGroup', schema.controlGroup as never);
	await drop('certification', schema.certification as never);
	await drop('subprocessor', schema.subprocessor as never);
	await drop('postureStatement', schema.postureStatement as never);
	await drop('document', schema.document as never);
	await drop('documentCategory', schema.documentCategory as never);
	await drop('updatePost', schema.updatePost as never);
	await drop(
		'ndaTemplate',
		schema.ndaTemplateVersion as never,
		schema.ndaTemplateVersion.templateId as never
	);
	await drop('ndaTemplate', schema.ndaTemplate as never);
	await drop('grant', schema.pendingAction as never, schema.pendingAction.grantId as never);
	await drop('grant', schema.oauthGrant as never);
	await drop('client', schema.oauthClient as never);
	await drop(
		'principal',
		schema.servicePrincipalCredential as never,
		schema.servicePrincipalCredential.principalId as never
	);
	await drop('principal', schema.servicePrincipal as never);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const inConsole = () => ({ kind: 'staff' as const, staffId, via: { kind: 'console' as const } });

async function agent() {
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
	track('client', client!.id);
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
	track('grant', grant!.id);
	return {
		kind: 'staff' as const,
		staffId,
		via: { kind: 'oauth' as const, grantId: grant!.id, clientHost: 'agent.example' }
	};
}

async function principal() {
	const { db, store } = await modules();
	const { id } = await store.createPrincipal(db, {
		name: 'Review test',
		description: '',
		scopes: ['content:read', 'content:write'],
		labelIds: [],
		byStaffId: staffId
	});
	track('principal', id);
	const credential = await store.addSecretCredential(db, {
		principalId: id,
		expiresAt: null,
		byStaffId: staffId
	});
	if (typeof credential !== 'object' || credential === null) throw new Error('no credential');
	return {
		kind: 'service' as const,
		principalId: id,
		credentialId: credential.credentialId,
		tokenScopes: ['content:read' as const, 'content:write' as const]
	};
}

type Actor = ReturnType<typeof inConsole> | Awaited<ReturnType<typeof agent>>;
type Row = Record<string, unknown> & { id: string; updatedAt: string };

async function run(
	name: string,
	actor: Actor | Awaited<ReturnType<typeof principal>>,
	input: unknown
) {
	const { getOperation, runOperation } = await modules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return (await runOperation(op, actor, input, { locale: 'en' })) as Row;
}

async function caught(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error as { code: string; pendingActionId?: string };
	}
	throw new Error('expected a refusal');
}

const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.map((key) => [key, row[key]]));
const slug = (prefix: string) => `review-${prefix}-${randomUUID().slice(0, 8)}`;
const en = (row: Row, field: string) =>
	(row.translations as Record<string, string>[]).find((entry) => entry.locale === 'en')?.[field];

interface Case {
	name: string;
	type: string;
	table: string;
	make: (publish: boolean) => Promise<Row>;
	change: (item: Row) => { op: string; input: Record<string, unknown> };
	read: (id: string) => Promise<unknown>;
	changed: unknown;
}

const TEXT = { de: 'Deutsch', en: 'planted text' };

const CASES: Case[] = [
	{
		name: 'answer text',
		type: 'answers',
		table: 'answer',
		make: async (publish) => {
			const category = await run('answer_categories.create', inConsole(), {
				slug: slug('faq'),
				translations: { de: { name: 'Allgemein' } }
			});
			track('answerCategory', category.id);
			const row = await run('answers.create', inConsole(), {
				slug: slug('answer'),
				categoryId: category.id,
				tier: 'public',
				translations: { de: { question: 'Verschlüsselt?', answer: 'Ja.' } }
			});
			track('answer', row.id);
			if (!publish) return row;
			return run('answers.update', inConsole(), {
				...pick(row, ['id', 'slug', 'categoryId', 'tier', 'position', 'ownerStaffId']),
				expectedUpdatedAt: row.updatedAt,
				reviewIntervalDays: null,
				published: true
			});
		},
		change: (item) => ({
			op: 'answers.set_translations',
			input: {
				id: item.id,
				expectedUpdatedAt: item.updatedAt,
				translations: { en: { question: 'Encrypted?', answer: TEXT.en } }
			}
		}),
		read: async (id) => en(await run('answers.get', inConsole(), { id }), 'answer'),
		changed: TEXT.en
	},
	...(['status', 'text'] as const).map((what): Case => ({
		name: `control ${what}`,
		type: 'controls',
		table: 'control',
		make: async (publish) => {
			const group = await run('control_groups.create', inConsole(), {
				slug: slug('group'),
				translations: { de: { name: 'Zugang' } }
			});
			track('controlGroup', group.id);
			const row = await run('controls.create', inConsole(), {
				slug: slug('control'),
				groupId: group.id,
				status: 'implemented',
				translations: { de: { title: 'MFA' } }
			});
			track('control', row.id);
			if (!publish) return row;
			return run('controls.update', inConsole(), {
				...pick(row, ['id', 'slug', 'groupId', 'status']),
				expectedUpdatedAt: row.updatedAt,
				evidence: [],
				ownerStaffId: null,
				reviewIntervalDays: null,
				published: true
			});
		},
		change: (item) =>
			what === 'status'
				? {
						op: 'controls.update',
						input: {
							...pick(item, ['id', 'slug', 'groupId', 'published']),
							expectedUpdatedAt: item.updatedAt,
							evidence: [],
							ownerStaffId: null,
							reviewIntervalDays: null,
							status: 'planned'
						}
					}
				: {
						op: 'controls.set_translations',
						input: {
							id: item.id,
							expectedUpdatedAt: item.updatedAt,
							translations: { en: { title: 'MFA', description: TEXT.en } }
						}
					},
		read: async (id) => {
			const row = await run('controls.get', inConsole(), { id });
			return what === 'status' ? row.status : en(row, 'description');
		},
		changed: what === 'status' ? 'planned' : TEXT.en
	})),
	{
		name: 'control group name',
		type: 'controls',
		table: 'controlGroup',
		make: async (publish) => {
			const group = await run('control_groups.create', inConsole(), {
				slug: slug('group'),
				translations: { de: { name: 'Zugang' } }
			});
			track('controlGroup', group.id);
			const control = await run('controls.create', inConsole(), {
				slug: slug('control'),
				groupId: group.id,
				status: 'implemented',
				translations: { de: { title: 'MFA' } }
			});
			track('control', control.id);
			if (publish) {
				await run('controls.update', inConsole(), {
					...pick(control, ['id', 'slug', 'groupId', 'status']),
					expectedUpdatedAt: control.updatedAt,
					evidence: [],
					ownerStaffId: null,
					reviewIntervalDays: null,
					published: true
				});
			}
			return (await run('control_groups.list', inConsole(), {}).then((rows) =>
				(rows as unknown as Row[]).find((row) => row.id === group.id)
			))!;
		},
		change: (item) => ({
			op: 'control_groups.update',
			input: {
				id: item.id,
				expectedUpdatedAt: item.updatedAt,
				translations: { en: { name: TEXT.en } }
			}
		}),
		read: async (id) =>
			(
				(await run('control_groups.list', inConsole(), {})) as unknown as {
					id: string;
					names: Record<string, string>;
				}[]
			).find((row) => row.id === id)?.names.en,
		changed: TEXT.en
	},
	{
		name: 'certification validity',
		type: 'certifications',
		table: 'certification',
		make: async (publish) => {
			const row = await run('certifications.create', inConsole(), {
				slug: slug('cert'),
				framework: 'ISO 27001',
				issuer: null,
				translations: { de: { scope: 'Alles' } }
			});
			track('certification', row.id);
			if (!publish) return row;
			return run('certifications.update', inConsole(), {
				...pick(row, [
					'id',
					'slug',
					'framework',
					'issuer',
					'certificateDocumentId',
					'ownerStaffId',
					'reviewIntervalDays',
					'validFrom',
					'validUntil'
				]),
				expectedUpdatedAt: row.updatedAt,
				published: true
			});
		},
		change: (item) => ({
			op: 'certifications.update',
			input: {
				...pick(item, [
					'id',
					'slug',
					'framework',
					'issuer',
					'published',
					'certificateDocumentId',
					'ownerStaffId',
					'reviewIntervalDays',
					'validFrom'
				]),
				expectedUpdatedAt: item.updatedAt,
				validUntil: '2031-12-31'
			}
		}),
		read: async (id) => (await run('certifications.get', inConsole(), { id })).validUntil,
		changed: '2031-12-31'
	},
	{
		name: 'subprocessor start date',
		type: 'subprocessors',
		table: 'subprocessor',
		make: async (publish) => {
			const row = await run('subprocessors.create', inConsole(), {
				slug: slug('sub'),
				name: 'Hoster GmbH',
				legalEntity: 'Hoster GmbH',
				country: 'DE',
				region: 'EU',
				translations: { de: { purpose: 'Hosting', dataCategories: 'Alle' } }
			});
			track('subprocessor', row.id);
			if (!publish) return row;
			return run('subprocessors.update', inConsole(), {
				...pick(row, SUBPROCESSOR_FIELDS),
				expectedUpdatedAt: row.updatedAt,
				published: true
			});
		},
		change: (item) => ({
			op: 'subprocessors.update',
			input: {
				...pick(item, [...SUBPROCESSOR_FIELDS, 'published']),
				expectedUpdatedAt: item.updatedAt,
				startedAt: '2030-01-01'
			}
		}),
		read: async (id) => (await run('subprocessors.get', inConsole(), { id })).startedAt,
		changed: '2030-01-01'
	},
	{
		name: 'posture statement text',
		type: 'posture',
		table: 'postureStatement',
		make: async (publish) => {
			const row = await run('posture.create', inConsole(), {
				slug: slug('posture'),
				translations: { de: { label: 'MFA', statement: 'Überall' } }
			});
			track('postureStatement', row.id);
			if (!publish) return row;
			return run('posture.update', inConsole(), {
				...pick(row, [
					'id',
					'slug',
					'status',
					'linkKind',
					'linkDocumentId',
					'linkSection',
					'linkUrl'
				]),
				expectedUpdatedAt: row.updatedAt,
				published: true
			});
		},
		change: (item) => ({
			op: 'posture.set_translations',
			input: {
				id: item.id,
				expectedUpdatedAt: item.updatedAt,
				translations: { en: { label: 'MFA', statement: TEXT.en } }
			}
		}),
		read: async (id) => en(await run('posture.get', inConsole(), { id }), 'statement'),
		changed: TEXT.en
	},
	{
		name: 'document title',
		type: 'documents',
		table: 'document',
		make: async (publish) => {
			const category = await run('document_categories.create', inConsole(), {
				slug: slug('cat'),
				translations: { de: { name: 'Richtlinien' } }
			});
			track('documentCategory', category.id);
			const row = await run('documents.create', inConsole(), {
				slug: slug('doc'),
				categoryId: category.id,
				tier: 'public',
				translations: { de: { title: 'Richtlinie' } }
			});
			track('document', row.id);
			if (!publish) return row;
			return run('documents.set_status', inConsole(), {
				id: row.id,
				expectedUpdatedAt: row.updatedAt,
				status: 'published'
			});
		},
		change: (item) => ({
			op: 'documents.set_translations',
			input: {
				id: item.id,
				expectedUpdatedAt: item.updatedAt,
				translations: { en: { title: TEXT.en } }
			}
		}),
		read: async (id) => en(await run('documents.get', inConsole(), { id }), 'title'),
		changed: TEXT.en
	},
	{
		name: 'update text',
		type: 'updates',
		table: 'updatePost',
		make: async (publish) => {
			const row = await run('updates.create', inConsole(), {
				slug: slug('update'),
				kind: 'advisory',
				translations: { de: { title: 'Hinweis', body: 'Text' } }
			});
			track('updatePost', row.id);
			if (!publish) return row;
			return run('updates.update', inConsole(), {
				...pick(row, ['id', 'slug', 'kind', 'subprocessors']),
				expectedUpdatedAt: row.updatedAt,
				publishedAt: new Date(Date.now() - 60_000).toISOString()
			});
		},
		change: (item) => ({
			op: 'updates.set_translations',
			input: {
				id: item.id,
				expectedUpdatedAt: item.updatedAt,
				translations: { en: { title: 'Notice', body: TEXT.en } }
			}
		}),
		read: async (id) => en(await run('updates.get', inConsole(), { id }), 'body'),
		changed: TEXT.en
	},
	{
		name: 'agreement name',
		type: 'agreements',
		table: 'ndaTemplate',
		make: async (publish) => {
			const row = await run('agreements.create', inConsole(), {
				slug: slug('nda'),
				translations: { de: { name: 'NDA' } }
			});
			track('ndaTemplate', row.id);
			if (!publish) return row;
			const { versionId } = (await run('agreements.create_version', inConsole(), {
				templateId: row.id
			})) as unknown as { versionId: string };
			const written = await run('agreements.set_body', inConsole(), {
				versionId,
				expectedUpdatedAt: await versionUpdatedAt(row.id, versionId),
				bodies: { de: '# NDA\n\nGeheim.', en: '# NDA\n\nSecret.' }
			});
			await run('agreements.publish_version', inConsole(), {
				versionId,
				expectedUpdatedAt: written.updatedAt
			});
			return run('agreements.get', inConsole(), { id: row.id });
		},
		change: (item) => ({
			op: 'agreements.set_translations',
			input: {
				id: item.id,
				expectedUpdatedAt: item.updatedAt,
				translations: { en: { name: TEXT.en } }
			}
		}),
		read: async (id) =>
			((await run('agreements.get', inConsole(), { id })).names as Record<string, string>).en,
		changed: TEXT.en
	}
];

const SUBPROCESSOR_FIELDS = [
	'id',
	'slug',
	'name',
	'legalEntity',
	'country',
	'region',
	'domain',
	'hostingProvider',
	'dpaUrl',
	'startedAt',
	'endedAt',
	'ownerStaffId',
	'reviewIntervalDays'
];

async function versionUpdatedAt(templateId: string, versionId: string) {
	const row = await run('agreements.get', inConsole(), { id: templateId });
	return (row.versions as Row[]).find((version) => version.id === versionId)!.updatedAt;
}

async function reviewing(type: string) {
	const { db, review } = await modules();
	await review.setReviewedTypes(db, [type as never]);
}

async function bump(table: string, id: string) {
	const { db, schema } = await modules();
	const target = schema[table as 'answer'];
	await db
		.update(target)
		.set({ updatedAt: sql`now() + interval '1 second'` })
		.where(eq(target.id, id));
}

describe.each(CASES)('review of $type: $name', (c) => {
	it('with review off, an agent changes a published item at once', async () => {
		const item = await c.make(true);
		const { op, input } = c.change(item);
		await run(op, await agent(), input);
		expect(await c.read(item.id)).toEqual(c.changed);
	});

	it('with review on, it waits, changes nothing, and confirming applies it', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const item = await c.make(true);
		const before = await c.read(item.id);
		await reviewing(c.type);
		const { op, input } = c.change(item);

		const refusal = await caught(run(op, await agent(), input));
		expect(refusal.code).toBe('confirmation_required');
		expect(await c.read(item.id)).toEqual(before);
		const [pending] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId!));
		expect(pending).toMatchObject({ operation: op });
		expect(pending!.description).toMatch(/^Change the /);

		const result = await confirmPendingAction(db, {
			id: refusal.pendingActionId!,
			staffId,
			via: 'console'
		});
		expect(result.outcome).toBe('confirmed');
		expect(await c.read(item.id)).toEqual(c.changed);
		const events = await db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(eq(schema.auditEvent.actorGrantId, pending!.grantId));
		const confirmation = {
			confirmedVia: 'console',
			confirmedBy: staffId,
			pendingActionId: refusal.pendingActionId
		};
		expect(events).toEqual([{ meta: expect.objectContaining(confirmation) }]);
	});

	it('a confirmation after another edit fails as stale', async () => {
		const { db, confirmPendingAction } = await modules();
		const item = await c.make(true);
		const before = await c.read(item.id);
		await reviewing(c.type);
		const { op, input } = c.change(item);
		const refusal = await caught(run(op, await agent(), input));
		expect(refusal.code).toBe('confirmation_required');

		await bump(c.table, item.id);
		const result = await confirmPendingAction(db, {
			id: refusal.pendingActionId!,
			staffId,
			via: 'console'
		});
		expect(result).toMatchObject({ outcome: 'failed', error: { code: 'conflict' } });
		expect(await c.read(item.id)).toEqual(before);
	});

	it('with review on, a draft is still the agent’s to change', async () => {
		const item = await c.make(false);
		await reviewing(c.type);
		const { op, input } = c.change(item);
		await run(op, await agent(), input);
		expect(await c.read(item.id)).toEqual(c.changed);
	});

	it('with review on, a service principal is not affected', async () => {
		const item = await c.make(true);
		await reviewing(c.type);
		const { op, input } = c.change(item);
		await run(op, await principal(), input);
		expect(await c.read(item.id)).toEqual(c.changed);
	});
});

describe('the review setting', () => {
	it('is per type: another type under review leaves this one alone', async () => {
		const item = await CASES[0]!.make(true);
		await reviewing('controls');
		const { op, input } = CASES[0]!.change(item);
		await run(op, await agent(), input);
		expect(await CASES[0]!.read(item.id)).toEqual(CASES[0]!.changed);
	});

	it('names every field a waiting update moves', async () => {
		const { db, schema } = await modules();
		const certification = CASES.find((c) => c.type === 'certifications')!;
		const item = await certification.make(true);
		await reviewing('certifications');
		const refusal = await caught(
			run('certifications.update', await agent(), {
				...certification.change(item).input,
				issuer: 'Somebody “else”'
			})
		);
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId!));
		expect(pending!.description).toBe(
			'Change the published certification “ISO 27001”: issuer from none to “Somebody "else"”; valid until from none to “2031-12-31”'
		);
	});

	it('the sentence is kept in German too, with German quotation marks, and read by locale', async () => {
		const { db, schema } = await modules();
		const { listPendingActions } = await import('../../src/lib/server/ops/pending');
		const certification = CASES.find((c) => c.type === 'certifications')!;
		const item = await certification.make(true);
		await reviewing('certifications');
		const refusal = await caught(
			run('certifications.update', await agent(), {
				...certification.change(item).input,
				issuer: 'Somebody “else”'
			})
		);
		const read = async (locale?: string) =>
			(await listPendingActions(db, { locale })).find((row) => row.id === refusal.pendingActionId)!
				.description;
		expect(await read('de')).toBe(
			'Veröffentlichte Zertifizierung „ISO 27001“ ändern: Zertifizierungsstelle: keine Angabe → „Somebody "else"“; Gültigkeitsende: keine Angabe → „2031-12-31“'
		);
		expect(await read('en')).toMatch(/^Change the published certification “ISO 27001”: /);
		expect(await read()).toBe(await read('en'));

		await db
			.update(schema.pendingAction)
			.set({ descriptions: {} })
			.where(eq(schema.pendingAction.id, refusal.pendingActionId!));
		expect(await read('de')).toBe(await read('en'));
	});

	it.each(['controls', 'subprocessors', 'certifications', 'documents'])(
		'an owner and a review interval of a published item under %s review do not wait',
		async (type) => {
			const { review, db } = await modules();
			const item = await CASES.find((entry) => entry.type === type)!.make(true);
			await review.setReviewedTypes(db, [type as never]);
			const fields = {
				controls: ['slug', 'groupId', 'status', 'published'],
				subprocessors: [...SUBPROCESSOR_FIELDS, 'published'],
				certifications: [
					'slug',
					'framework',
					'issuer',
					'published',
					'certificateDocumentId',
					'validFrom',
					'validUntil'
				],
				documents: ['slug', 'categoryId', 'tier', 'groupIds']
			}[type]!;
			const input = {
				...pick(item, fields),
				id: item.id,
				...(type === 'controls' && { evidence: [] }),
				expectedUpdatedAt: item.updatedAt,
				ownerStaffId: staffId,
				reviewIntervalDays: 90
			};

			expect(await run(`${type}.update`, await agent(), input)).toMatchObject({
				ownerStaffId: staffId,
				reviewIntervalDays: 90
			});
			const { updatedAt } = await run(`${type}.get`, inConsole(), { id: item.id });
			expect(
				await caught(
					run(`${type}.update`, inConsole(), {
						...input,
						expectedUpdatedAt: updatedAt,
						ownerStaffId: randomUUID()
					})
				)
			).toMatchObject({ field: 'ownerStaffId' });
		}
	);

	it('a call that changes nothing does not wait', async () => {
		const certification = CASES.find((c) => c.type === 'certifications')!;
		const item = await certification.make(true);
		await reviewing('certifications');
		await run('certifications.update', await agent(), {
			...certification.change(item).input,
			validUntil: null
		});
	});

	it('every operation under review can describe and pin what waits', async () => {
		const { getOperation } = await modules();
		const { listOperations } = await import('../../src/lib/server/ops/registry');
		expect(getOperation('controls.set_translations')?.review?.type).toBe('controls');
		for (const op of listOperations().filter((entry) => entry.review)) {
			expect(op.describe, op.name).toBeTypeOf('function');
			expect(op.pin, op.name).toBeTypeOf('function');
			expect(op.readOnly, op.name).toBeFalsy();
		}
	});
});
