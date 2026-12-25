import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { opsModules, caught, inConsole, trackPeople, type Actor } from '../helpers/ops';

const people = trackPeople();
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-updates-'))
	});
});

const posts: string[] = [];
const subprocessors: string[] = [];

afterAll(async () => {
	const { db, schema } = await opsModules();
	if (posts.length > 0) {
		await db.delete(schema.updatePost).where(inArray(schema.updatePost.id, posts));
	}
	if (subprocessors.length > 0) {
		await db.delete(schema.subprocessor).where(inArray(schema.subprocessor.id, subprocessors));
	}
	await people.release();
});

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await opsModules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor, input, { locale: 'en' });
}

type AdminUpdate = {
	id: string;
	slug: string;
	kind: string;
	publishedAt: string | null;
	subprocessors: { id: string; direction: 'added' | 'removed' }[];
	updatedAt: string;
};

async function newUpdate(actor: Actor): Promise<AdminUpdate> {
	const created = (await run('updates.create', actor, {
		slug: `ops-upd-${randomUUID().slice(0, 8)}`,
		kind: 'advisory'
	})) as AdminUpdate;
	posts.push(created.id);
	return created;
}

async function newSubprocessor(actor: Actor, name = 'Hetzner'): Promise<string> {
	const created = (await run('subprocessors.create', actor, {
		slug: `ops-upd-sub-${randomUUID().slice(0, 8)}`,
		name,
		legalEntity: 'Hetzner Online GmbH',
		country: 'DE',
		region: 'Falkenstein'
	})) as { id: string };
	subprocessors.push(created.id);
	return created.id;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await opsModules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

async function pending(id: string) {
	const { db, schema } = await opsModules();
	const [row] = await db.select().from(schema.pendingAction).where(eq(schema.pendingAction.id, id));
	return row!;
}

function updateInput(current: AdminUpdate, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		kind: current.kind,
		publishedAt: current.publishedAt,
		subprocessors: current.subprocessors,
		...overrides
	};
}

const NO_TEXT =
	'. It has no text in a language of the portal yet: nothing appears and nobody is emailed until one is added';
const PAST = '2026-12-01T09:30:00.000Z';

const added = (id: string) => ({ id, direction: 'added' as const });

describe('update operations', () => {
	it('create writes update.created with the console meta', async () => {
		const id = await people.person();
		const created = await newUpdate(inConsole(id));

		expect(created).toMatchObject({ kind: 'advisory', publishedAt: null, subprocessors: [] });
		expect(created.updatedAt).toEqual(expect.any(String));
		const [event] = await events('update.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'update_post',
			meta: { slug: created.slug, kind: 'advisory' }
		});
	});

	it("update writes update.updated with the console's meta, and update.published for a live post", async () => {
		const id = await people.person();
		const created = await newUpdate(inConsole(id));
		const linked = await newSubprocessor(inConsole(id));

		const updated = (await run(
			'updates.update',
			inConsole(id),
			updateInput(created, { kind: 'subprocessor', subprocessors: [added(linked)] })
		)) as AdminUpdate;
		expect(updated).toMatchObject({ kind: 'subprocessor', subprocessors: [added(linked)] });
		const [draft] = await events('update.updated', created.id);
		expect(draft).toMatchObject({
			actorId: id,
			subjectType: 'update_post',
			meta: {
				slug: created.slug,
				kind: 'subprocessor',
				publishedAt: null,
				subprocessorIds: [linked],
				removedSubprocessorIds: []
			}
		});

		const live = (await run(
			'updates.update',
			inConsole(id),
			updateInput(updated, { publishedAt: '2026-12-01T10:30:00+01:00' })
		)) as AdminUpdate;
		expect(live.publishedAt).toBe(PAST);
		const [published] = await events('update.published', created.id);
		expect(published).toMatchObject({
			meta: {
				slug: created.slug,
				kind: 'subprocessor',
				publishedAt: PAST,
				subprocessorIds: [linked]
			}
		});
		expect(published!.meta).not.toHaveProperty('confirmedVia');
	});

	it('an agent edits a post without asking while its date stays', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(inConsole(id));
		const live = (await run(
			'updates.update',
			inConsole(id),
			updateInput(created, { publishedAt: PAST })
		)) as AdminUpdate;

		const linked = await newSubprocessor(inConsole(id));
		expect(
			await run(
				'updates.update',
				agent,
				updateInput(live, {
					subprocessors: [added(linked)],
					publishedAt: '2026-12-01T10:30:00+01:00'
				})
			)
		).toMatchObject({ subprocessors: [added(linked)], publishedAt: PAST });
	});

	it('an agent records what a live post announces without asking; the meta names the removals', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(inConsole(id));
		const live = (await run(
			'updates.update',
			inConsole(id),
			updateInput(created, { publishedAt: PAST })
		)) as AdminUpdate;
		const gone = await newSubprocessor(inConsole(id));
		const joined = await newSubprocessor(inConsole(id));

		const linked = (await run(
			'updates.update',
			agent,
			updateInput(live, {
				subprocessors: [
					{ id: gone, direction: 'removed' },
					{ id: joined, direction: 'added' }
				]
			})
		)) as AdminUpdate;
		expect(linked.subprocessors).toEqual(
			expect.arrayContaining([
				{ id: gone, direction: 'removed' },
				{ id: joined, direction: 'added' }
			])
		);
		const [event] = (await events('update.published', created.id)).filter(
			(row) => (row.meta as { subprocessorIds?: string[] }).subprocessorIds?.length === 2
		);
		expect(event!.meta).toMatchObject({
			subprocessorIds: [gone, joined],
			removedSubprocessorIds: [gone]
		});

		expect(
			await caught(
				run(
					'updates.update',
					agent,
					updateInput(linked, {
						kind: 'document',
						subprocessors: [
							{ id: gone, direction: 'added' },
							{ id: joined, direction: 'added' }
						]
					})
				)
			)
		).toMatchObject({ code: 'invalid', field: 'kind' });
	});

	it('under review, the waiting change names each link and what it announces', async () => {
		const { db, schema } = await opsModules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(inConsole(id));
		const kept = await newSubprocessor(inConsole(id), 'Kept');
		const turned = await newSubprocessor(inConsole(id), 'Turned');
		const dropped = await newSubprocessor(inConsole(id), 'Dropped');
		const fresh = await newSubprocessor(inConsole(id), 'Fresh');
		const live = (await run(
			'updates.update',
			inConsole(id),
			updateInput(created, {
				publishedAt: PAST,
				subprocessors: [added(kept), added(turned), { id: dropped, direction: 'removed' }]
			})
		)) as AdminUpdate;

		await setReviewedTypes(db, ['updates']);
		try {
			const refusal = (await caught(
				run(
					'updates.update',
					agent,
					updateInput(live, {
						subprocessors: [
							added(kept),
							{ id: turned, direction: 'removed' },
							{ id: fresh, direction: 'removed' }
						]
					})
				)
			)) as { code: string; pendingActionId: string };
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			const [waiting] = await db
				.select({ description: schema.pendingAction.description })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.description).toBe(
				`Change the dated update ${created.slug}: announces the removal of \u201cTurned\u201d, no longer its addition; announces the removal of \u201cFresh\u201d; no longer announces the removal of \u201cDropped\u201d`
			);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('a subprocessor named twice is invalid on subprocessors', async () => {
		const id = await people.person();
		const created = await newUpdate(inConsole(id));
		const linked = await newSubprocessor(inConsole(id));

		expect(
			await caught(
				run(
					'updates.update',
					inConsole(id),
					updateInput(created, {
						subprocessors: [added(linked), { id: linked, direction: 'removed' }]
					})
				)
			)
		).toMatchObject({ code: 'invalid', field: 'subprocessors' });
	});

	it('changing the kind of a dated post through an agent needs confirmation; with another change it is invalid on kind', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(inConsole(id));
		const live = (await run(
			'updates.update',
			inConsole(id),
			updateInput(created, { publishedAt: PAST })
		)) as AdminUpdate;

		const refusal = (await caught(
			run('updates.update', agent, updateInput(live, { kind: 'document' }))
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		expect((await pending(refusal.pendingActionId)).description).toBe(
			`Move the update ${created.slug} from advisory to document updates; subscribers to document updates may be emailed about it${NO_TEXT}`
		);
		expect(await run('updates.get', agent, { id: created.id })).toMatchObject({
			kind: 'advisory'
		});

		for (const other of [
			{ slug: `ops-upd-${randomUUID().slice(0, 8)}` },
			{ subprocessors: [added(await newSubprocessor(inConsole(id)))] }
		]) {
			expect(
				await caught(
					run('updates.update', agent, updateInput(live, { kind: 'document', ...other }))
				)
			).toMatchObject({ code: 'invalid', field: 'kind' });
		}
		expect(
			await caught(
				run('updates.update', agent, updateInput(live, { kind: 'document', publishedAt: null }))
			)
		).toMatchObject({ code: 'invalid', field: 'publishedAt' });

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toEqual({ outcome: 'confirmed' });
		const [moved] = await events('update.published', created.id).then((rows) =>
			rows.filter((row) => (row.meta as { kind?: string }).kind === 'document')
		);
		expect(moved).toMatchObject({ meta: { kind: 'document', confirmedVia: 'console' } });
	});

	it('changing the kind of a draft through an agent is allowed', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(agent);

		expect(
			await run('updates.update', agent, updateInput(created, { kind: 'document' }))
		).toMatchObject({ kind: 'document', publishedAt: null });
	});

	it('setting publishedAt through an agent needs confirmation; with another change it is invalid on publishedAt', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(agent);

		const refusal = (await caught(
			run('updates.update', agent, updateInput(created, { publishedAt: PAST }))
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		expect((await pending(refusal.pendingActionId)).description).toBe(
			`Publish the update ${created.slug} on 2026-12-01 09:30 UTC; from then it can appear on the portal, and subscribers to advisory updates may be emailed about it${NO_TEXT}`
		);
		expect(await run('updates.get', agent, { id: created.id })).toMatchObject({
			publishedAt: null
		});

		for (const other of [
			{ kind: 'document' },
			{ slug: `ops-upd-${randomUUID().slice(0, 8)}` },
			{ subprocessors: [added(await newSubprocessor(inConsole(id)))] }
		]) {
			expect(
				await caught(
					run('updates.update', agent, updateInput(created, { publishedAt: PAST, ...other }))
				)
			).toMatchObject({ code: 'invalid', field: 'publishedAt' });
		}

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toEqual({ outcome: 'confirmed' });
		const [published] = await events('update.published', created.id);
		expect(published).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { publishedAt: PAST, confirmedVia: 'console' }
		});
	});

	it('a future publishedAt through an agent needs confirmation', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(agent);

		const refusal = (await caught(
			run(
				'updates.update',
				agent,
				updateInput(created, { publishedAt: '2030-01-01T08:00:00+02:00' })
			)
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		expect((await pending(refusal.pendingActionId)).description).toBe(
			`Publish the update ${created.slug} on 2030-01-01 06:00 UTC; from then it can appear on the portal, and subscribers to advisory updates may be emailed about it${NO_TEXT}`
		);
		await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' });

		expect(await events('update.published', created.id)).toHaveLength(0);
		const [scheduled] = await events('update.updated', created.id);
		expect(scheduled).toMatchObject({
			meta: { publishedAt: '2030-01-01T06:00:00.000Z', confirmedVia: 'console' }
		});

		const current = (await run('updates.get', agent, { id: created.id })) as AdminUpdate;
		const moved = (await caught(
			run('updates.update', agent, updateInput(current, { publishedAt: '2030-02-01T06:00:00Z' }))
		)) as { code: string; pendingActionId: string };
		expect(moved).toMatchObject({ code: 'confirmation_required' });
		expect((await pending(moved.pendingActionId)).description).toBe(
			`Move the update ${created.slug} to 2030-02-01 06:00 UTC; subscribers to advisory updates may be emailed about it again${NO_TEXT}`
		);
	});

	it('clearing publishedAt through an agent needs confirmation, described as a withdrawal', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(inConsole(id));
		const live = (await run(
			'updates.update',
			inConsole(id),
			updateInput(created, { publishedAt: PAST })
		)) as AdminUpdate;

		const refusal = (await caught(
			run('updates.update', agent, updateInput(live, { publishedAt: null }))
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		expect((await pending(refusal.pendingActionId)).description).toBe(
			`Withdraw the update ${created.slug} from the portal`
		);
		expect(await run('updates.get', agent, { id: created.id })).toMatchObject({
			publishedAt: PAST
		});
	});

	it('a pending publish confirmed after an edit fails as stale', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(agent);

		expect(
			await caught(
				run(
					'updates.update',
					agent,
					updateInput(created, { publishedAt: PAST, expectedUpdatedAt: '2999-01-01T00:00:00.000Z' })
				)
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		const refusal = (await caught(
			run('updates.update', agent, updateInput(created, { publishedAt: PAST }))
		)) as { code: string; pendingActionId: string };
		expect((await pending(refusal.pendingActionId)).input).toMatchObject({
			expectedUpdatedAt: created.updatedAt
		});

		await run('updates.update', agent, updateInput(created, { kind: 'document' }));

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedUpdatedAt' } });
		expect(await run('updates.get', agent, { id: created.id })).toMatchObject({
			kind: 'document',
			publishedAt: null
		});
		expect(await events('update.published', created.id)).toHaveLength(0);
	});

	it('stale expectedUpdatedAt is a conflict and writes nothing', async () => {
		const id = await people.person();
		const created = await newUpdate(inConsole(id));
		await run('updates.update', inConsole(id), updateInput(created, { kind: 'document' }));

		expect(
			await caught(
				run('updates.update', inConsole(id), updateInput(created, { kind: 'certification' }))
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('update.updated', created.id)).toHaveLength(1);
		expect(await run('updates.get', inConsole(id), { id: created.id })).toMatchObject({
			kind: 'document'
		});
	});

	it('taken slug is a conflict on slug', async () => {
		const id = await people.person();
		const first = await newUpdate(inConsole(id));
		const second = await newUpdate(inConsole(id));

		expect(
			await caught(run('updates.update', inConsole(id), updateInput(second, { slug: first.slug })))
		).toMatchObject({ code: 'conflict', field: 'slug' });
		expect(
			await caught(run('updates.create', inConsole(id), { slug: first.slug, kind: 'advisory' }))
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	it('a subprocessor that does not exist is invalid on subprocessors', async () => {
		const id = await people.person();
		const created = await newUpdate(inConsole(id));

		expect(
			await caught(
				run(
					'updates.update',
					inConsole(id),
					updateInput(created, { subprocessors: [added(randomUUID())] })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'subprocessors' });
	});

	it('set_translations refuses a half-filled locale', async () => {
		const id = await people.person();
		const created = await newUpdate(inConsole(id));

		expect(
			await caught(
				run('updates.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { en: { title: 'Incident' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'body', locale: 'en' });

		const result = (await run('updates.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { en: { title: '', body: ' ' }, de: { title: 'Vorfall', body: 'Behoben.' } }
		})) as { translations: unknown[]; updatedAt: string };
		expect(result.translations).toEqual([{ locale: 'de', title: 'Vorfall', body: 'Behoben.' }]);
		expect(result.updatedAt).not.toBe(created.updatedAt);
		const [event] = await events('update.translation.updated', created.id);
		expect(event).toMatchObject({ subjectType: 'update_post', meta: { locales: ['de'] } });
	});

	it('a pending delete confirmed after an edit fails as stale', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);
		const created = await newUpdate(inConsole(id));
		const dated = (await run(
			'updates.update',
			inConsole(id),
			updateInput(created, { publishedAt: PAST })
		)) as AdminUpdate;

		const refusal = (await caught(run('updates.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		expect((await pending(refusal.pendingActionId)).input).toMatchObject({
			expectedUpdatedAt: dated.updatedAt
		});

		await run('updates.update', inConsole(id), updateInput(dated, { kind: 'document' }));

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedUpdatedAt' } });
		expect(await run('updates.get', inConsole(id), { id: created.id })).toMatchObject({
			kind: 'document',
			publishedAt: PAST
		});
		expect(await events('update.deleted', created.id)).toHaveLength(0);
	});

	it('deleting a draft through an agent is allowed; a published or scheduled one needs confirmation', async () => {
		const { confirmPendingAction, db } = await opsModules();
		const id = await people.person();
		const agent = await people.agentOf(id);

		const draft = await newUpdate(inConsole(id));
		expect(await run('updates.delete', agent, { id: draft.id })).toEqual({ deleted: true });
		const [gone] = await events('update.deleted', draft.id);
		expect(gone).toMatchObject({ actorId: id, subjectType: 'update_post', meta: null });

		for (const publishedAt of [PAST, '2030-01-01T00:00:00.000Z']) {
			const created = await newUpdate(inConsole(id));
			await run('updates.update', inConsole(id), updateInput(created, { publishedAt }));

			const refusal = (await caught(run('updates.delete', agent, { id: created.id }))) as {
				code: string;
				pendingActionId: string;
			};
			expect(refusal.code).toBe('confirmation_required');
			expect((await pending(refusal.pendingActionId)).description).toBe(
				`Delete the ${publishedAt === PAST ? 'published' : 'scheduled'} update ${created.slug}`
			);
			expect(await run('updates.get', agent, { id: created.id })).toMatchObject({ publishedAt });

			expect(
				await confirmPendingAction(db, {
					id: refusal.pendingActionId,
					staffId: id,
					via: 'console'
				})
			).toEqual({ outcome: 'confirmed' });
			const [deleted] = await events('update.deleted', created.id);
			expect(deleted).toMatchObject({
				actorId: id,
				actorGrantId: agent.via.grantId,
				meta: { confirmedVia: 'console' }
			});
		}
	});
});

describe('the texts of a dated update', () => {
	const text = (title: string) => ({ title, body: 'Text.' });
	const FUTURE = '2030-01-01T08:00:00.000Z';

	async function dated(
		staffId: string,
		publishedAt: string | null,
		translations: Record<string, { title: string; body: string }>
	): Promise<AdminUpdate> {
		const created = (await run('updates.create', inConsole(staffId), {
			slug: `ops-upd-${randomUUID().slice(0, 8)}`,
			kind: 'advisory',
			translations
		})) as AdminUpdate;
		posts.push(created.id);
		return (await run(
			'updates.update',
			inConsole(staffId),
			updateInput(created, { publishedAt })
		)) as AdminUpdate;
	}

	const write = (
		actor: Actor,
		item: AdminUpdate,
		translations: Record<string, { title: string; body: string }>
	) =>
		run('updates.set_translations', actor, {
			id: item.id,
			expectedUpdatedAt: item.updatedAt,
			translations
		});

	async function shownIn(item: AdminUpdate): Promise<string[]> {
		const { db } = await opsModules();
		const { listPublicUpdates } = await import('../../src/lib/server/content/updates');
		const shown: string[] = [];
		for (const locale of ['de', 'en']) {
			const rows = await listPublicUpdates(db, { locale, defaultLocale: 'de' });
			if (rows.some((row) => row.id === item.id)) shown.push(locale);
		}
		return shown;
	}

	it.each([
		['the first one', {}, { en: text('First') }, 'English', 'English', ['en']],
		[
			'the first one, in the default language',
			{},
			{ de: text('First') },
			'German',
			'German and English',
			['de', 'en']
		],
		[
			'the default language after another',
			{ en: text('First') },
			{ de: text('Second') },
			'German',
			'German',
			['de', 'en']
		]
	] as const)(
		'an agent adding %s to a published update waits, and it shows once confirmed',
		async (_, stored, added, languages, readers, shown) => {
			const { db, schema, confirmPendingAction } = await opsModules();
			const id = await people.person();
			const live = await dated(id, PAST, stored);
			const before = await shownIn(live);

			const refusal = (await caught(write(await people.agentOf(id), live, added))) as {
				code: string;
				pendingActionId: string;
			};
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			expect(await shownIn(live)).toEqual(before);
			const name = 'en' in stored ? '“First”' : live.slug;
			const row = await pending(refusal.pendingActionId);
			expect(row.description).toBe(
				`Add the text of the published update ${name} in ${languages}; it then appears on the portal in ${readers}, and subscribers to advisory updates may be emailed about it`
			);

			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' });
			expect(await shownIn(live)).toEqual(shown);
			const [event] = await db
				.select()
				.from(schema.auditEvent)
				.where(
					and(
						eq(schema.auditEvent.subjectId, live.id),
						eq(schema.auditEvent.action, 'update.translation.updated')
					)
				);
			expect(event?.meta).toMatchObject({ confirmedVia: 'console' });
		}
	);

	it('an agent adding the first text to a scheduled update waits, and the sentence names the day', async () => {
		const id = await people.person();
		const item = await dated(id, FUTURE, {});
		const refusal = (await caught(
			write(await people.agentOf(id), item, { de: text('Erster') })
		)) as { pendingActionId: string };

		expect((await pending(refusal.pendingActionId)).description).toBe(
			`Add the text of the scheduled update ${item.slug} in German; it can then appear on the portal in German and English from 2030-01-01 08:00 UTC, and subscribers to advisory updates may be emailed about it from then`
		);
	});

	it.each([
		['a text its readers have', PAST, { de: text('Alt') }, { de: text('Neu') }],
		[
			'a further language once the default has a text',
			PAST,
			{ de: text('Alt') },
			{ en: text('New') }
		],
		['the first text of a draft', null, {}, { de: text('Neu') }]
	] as const)('an agent writes %s without asking', async (_, date, stored, next) => {
		const id = await people.person();
		const item = await dated(id, date, stored);
		await expect(write(await people.agentOf(id), item, next)).resolves.toBeDefined();
	});

	it('a text that would show the update changes no other text', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const item = await dated(id, PAST, { en: text('First') });

		expect(
			await caught(write(agent, item, { de: text('Erster'), en: text('Edited') }))
		).toMatchObject({ code: 'invalid', field: 'translations' });
		expect(
			await caught(write(agent, item, { de: text('Erster'), en: text('First') }))
		).toMatchObject({ code: 'confirmation_required' });
	});

	it('a confirmation fails once the update has changed', async () => {
		const { db, confirmPendingAction } = await opsModules();
		const id = await people.person();
		const item = await dated(id, FUTURE, {});
		const refusal = (await caught(
			write(await people.agentOf(id), item, { de: text('Erster') })
		)) as { pendingActionId: string };
		await run('updates.update', inConsole(id), updateInput(item, { publishedAt: PAST }));

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedUpdatedAt' } });
		expect(await shownIn(item)).toEqual([]);
	});
});

describe('an update is named by its title', () => {
	const title = () => `Planned maintenance ${randomUUID().slice(0, 8)}`;

	it('a create with a title and no slug makes the slug from the default-locale title', async () => {
		const id = await people.person();
		const name = title();
		const created = (await run('updates.create', inConsole(id), {
			kind: 'advisory',
			translations: {
				de: { title: name, body: 'Text.' },
				en: { title: `${name} (en)`, body: 'Text.' }
			}
		})) as AdminUpdate & { titles: Record<string, string> };
		posts.push(created.id);

		expect(created.slug).toBe(name.toLowerCase().replace(/ /g, '-'));
		expect(created.titles).toEqual({ de: name, en: `${name} (en)` });
		const [event] = await events('update.created', created.id);
		expect(event?.meta).toMatchObject({ slug: created.slug, name });
	});

	it('a second update with the same title gets the next free slug', async () => {
		const id = await people.person();
		const name = title();
		const input = { kind: 'advisory', translations: { de: { title: name, body: 'Text.' } } };
		const first = (await run('updates.create', inConsole(id), input)) as AdminUpdate;
		const second = (await run('updates.create', inConsole(id), input)) as AdminUpdate;
		posts.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('a create with neither a slug nor a title is invalid on slug', async () => {
		const id = await people.person();
		expect(await caught(run('updates.create', inConsole(id), { kind: 'advisory' }))).toMatchObject({
			code: 'invalid',
			field: 'slug'
		});
	});

	it('the sentence a person confirms quotes the title, not the slug', async () => {
		const id = await people.person();
		const agent = await people.agentOf(id);
		const name = title();
		const created = (await run('updates.create', agent, {
			kind: 'advisory',
			translations: {
				de: { title: `${name} (de)`, body: 'Text.' },
				en: { title: name, body: 'Text.' }
			}
		})) as AdminUpdate;
		posts.push(created.id);

		const refusal = (await caught(
			run('updates.update', agent, updateInput(created, { publishedAt: PAST }))
		)) as { pendingActionId: string };
		expect((await pending(refusal.pendingActionId)).description).toBe(
			`Publish the update “${name}” on 2026-12-01 09:30 UTC; from then it can appear on the portal, and subscribers to advisory updates may be emailed about it`
		);
	});

	it('the delete event names the update as it read', async () => {
		const id = await people.person();
		const name = title();
		const created = (await run('updates.create', inConsole(id), {
			kind: 'advisory',
			translations: { de: { title: name, body: 'Text.' } }
		})) as AdminUpdate;
		posts.push(created.id);

		await run('updates.delete', inConsole(id), { id: created.id });
		const [event] = await events('update.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});
});
