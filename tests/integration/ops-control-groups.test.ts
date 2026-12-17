import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The control group operations (operations spec §Operations): the console's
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-groups-'))
	});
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
const groups: string[] = [];
const controls: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	// The controls go first, whatever group they sit in: the file deletes only
	// what it created, and a group's cascade must not be what removes them.
	if (controls.length > 0) {
		await db.delete(schema.control).where(inArray(schema.control.id, controls));
	}
	if (groups.length > 0) {
		await db.delete(schema.controlGroup).where(inArray(schema.controlGroup.id, groups));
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

const inConsole = (staffId: string) => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'console' as const }
});
type Actor = ReturnType<typeof inConsole>;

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

type AdminGroup = {
	id: string;
	slug: string;
	position: number;
	names: Record<string, string>;
	descriptions: Record<string, string | null>;
	updatedAt: string;
};

async function newGroup(actor: Actor, translations: Record<string, Record<string, string>> = {}) {
	const created = (await run('control_groups.create', actor, {
		slug: `ops-group-${randomUUID().slice(0, 8)}`,
		translations
	})) as AdminGroup;
	groups.push(created.id);
	return created;
}

async function current(actor: Actor, id: string) {
	const list = (await run('control_groups.list', actor, {})) as AdminGroup[];
	return list.find((group) => group.id === id)!;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

async function addControl(groupId: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.insert(schema.control)
		.values({ slug: `ops-groups-control-${randomUUID().slice(0, 8)}`, groupId })
		.returning({ id: schema.control.id });
	controls.push(row!.id);
	return row!.id;
}

describe('control group operations', () => {
	it('create without a position puts the group first, as the console does', async () => {
		const id = await person();
		expect(await newGroup(inConsole(id))).toMatchObject({ position: 0 });
	});

	it('create writes control_group.created with the console meta and the names', async () => {
		const id = await person();
		const created = await newGroup(inConsole(id), { en: { name: 'Access', description: 'Who' } });

		expect(created).toMatchObject({
			position: 0,
			names: { en: 'Access' },
			descriptions: { en: 'Who' }
		});
		const [event] = await events('control_group.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'control_group',
			meta: { slug: created.slug, name: 'Access' }
		});
	});

	it('create with a taken slug is a conflict on slug and writes no group', async () => {
		const id = await person();
		const first = await newGroup(inConsole(id));
		expect(
			await caught(
				run('control_groups.create', inConsole(id), {
					slug: first.slug,
					position: 0,
					translations: {}
				})
			)
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	it('update writes control_group.updated and the names', async () => {
		const id = await person();
		const created = await newGroup(inConsole(id));

		const updated = (await run('control_groups.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			position: 3,
			translations: { de: { name: 'Zugriff', description: '' }, en: { name: '', description: '' } }
		})) as AdminGroup;

		expect(updated).toMatchObject({ position: 3, names: { de: 'Zugriff' } });
		expect(updated.names.en).toBeUndefined();
		const [event] = await events('control_group.updated', created.id);
		expect(event).toMatchObject({ actorId: id, subjectType: 'control_group' });
		expect(event!.meta).toEqual({ name: 'Zugriff' });
	});

	it('a locale with a description and no name is skipped, as the console always did', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const created = await newGroup(inConsole(id));
		const updated = (await run('control_groups.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { en: { name: '', description: 'Only a description' } }
		})) as AdminGroup;

		expect(updated.names.en).toBeUndefined();
		const rows = await db
			.select()
			.from(schema.controlGroupTranslation)
			.where(eq(schema.controlGroupTranslation.groupId, created.id));
		expect(rows).toHaveLength(0);
	});

	it('an update without position keeps the position', async () => {
		const id = await person();
		const created = await newGroup(inConsole(id));
		const set = (await run('control_groups.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			position: 7,
			translations: {}
		})) as AdminGroup;
		const kept = (await run('control_groups.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: set.updatedAt,
			translations: { en: { name: 'Access', description: '' } }
		})) as AdminGroup;
		expect(kept.position).toBe(7);
	});

	it('stale expectedUpdatedAt is a conflict and writes nothing', async () => {
		const id = await person();
		const created = await newGroup(inConsole(id));
		await run('control_groups.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			position: 1,
			translations: {}
		});

		expect(
			await caught(
				run('control_groups.update', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					position: 9,
					translations: {}
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('control_group.updated', created.id)).toHaveLength(1);
		expect((await current(inConsole(id), created.id)).position).toBe(1);
	});

	it('update of a group that is gone is not_found', async () => {
		const id = await person();
		expect(
			await caught(
				run('control_groups.update', inConsole(id), {
					id: randomUUID(),
					expectedUpdatedAt: new Date().toISOString(),
					position: 0,
					translations: {}
				})
			)
		).toMatchObject({ code: 'not_found' });
	});

	it('delete refuses a non-empty group with precondition and keeps its controls', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const created = await newGroup(inConsole(id));
		const controlId = await addControl(created.id);

		expect(
			await caught(run('control_groups.delete', inConsole(id), { id: created.id }))
		).toMatchObject({ code: 'precondition', field: 'id' });

		expect(await current(inConsole(id), created.id)).toBeDefined();
		const kept = await db
			.select({ id: schema.control.id })
			.from(schema.control)
			.where(eq(schema.control.id, controlId));
		expect(kept).toHaveLength(1);
		expect(await events('control_group.deleted', created.id)).toHaveLength(0);
	});

	it('delete of an empty group writes control_group.deleted', async () => {
		const id = await person();
		const created = await newGroup(inConsole(id));

		expect(await run('control_groups.delete', inConsole(id), { id: created.id })).toEqual({
			deleted: true
		});
		expect(await events('control_group.deleted', created.id)).toHaveLength(1);
		expect(
			((await run('control_groups.list', inConsole(id), {})) as AdminGroup[]).some(
				(group) => group.id === created.id
			)
		).toBe(false);
	});

	it('a second delete is not_found and writes nothing', async () => {
		const id = await person();
		const created = await newGroup(inConsole(id));
		await run('control_groups.delete', inConsole(id), { id: created.id });

		expect(
			await caught(run('control_groups.delete', inConsole(id), { id: created.id }))
		).toMatchObject({ code: 'not_found' });
		expect(await events('control_group.deleted', created.id)).toHaveLength(1);
	});

	it('an agent may run every group operation without confirmation', async () => {
		const { getOperation } = await modules();
		for (const name of ['list', 'create', 'update', 'delete']) {
			expect(getOperation(`control_groups.${name}`)?.agent).toBe('allowed');
		}
	});

	// What Postgres would refuse, or store without limit, is refused before it
	// is asked (see controls.update).
	it('a position outside the column is invalid on create and on update', async () => {
		const id = await person();
		expect(
			await caught(
				run('control_groups.create', inConsole(id), {
					slug: `ops-bound-${randomUUID().slice(0, 8)}`,
					position: 3_000_000_000,
					translations: { de: { name: 'Zugriff' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'position' });

		const created = await newGroup(inConsole(id));
		expect(
			await caught(
				run('control_groups.update', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					position: -3_000_000_000,
					translations: {}
				})
			)
		).toMatchObject({ code: 'invalid', field: 'position' });
	});
});

// The console names things, it does not slug them (12 Dec 2026): a group is
// created from its name, and its events name it.
describe('a control group is named by its name', () => {
	const unique = () => `Access control ${randomUUID().slice(0, 8)}`;
	const create = (actor: Actor, translations: Record<string, Record<string, string>>) =>
		run('control_groups.create', actor, { translations }) as Promise<AdminGroup>;

	it('a create with no slug makes the slug from the default-locale name', async () => {
		const id = await person();
		const name = unique();
		const created = await create(inConsole(id), {
			de: { name, description: '' },
			en: { name: `${name} (en)`, description: '' }
		});
		groups.push(created.id);

		expect(created.slug).toBe(name.toLowerCase().replace(/ /g, '-'));
		const [event] = await events('control_group.created', created.id);
		expect(event?.meta).toEqual({ slug: created.slug, name });
	});

	it('a second group with the same name gets the next free slug', async () => {
		const id = await person();
		const name = unique();
		const first = await create(inConsole(id), { de: { name } });
		const second = await create(inConsole(id), { de: { name } });
		groups.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('a create with neither a slug nor a name is invalid on slug', async () => {
		const id = await person();
		expect(await caught(create(inConsole(id), {}))).toMatchObject({
			code: 'invalid',
			field: 'slug'
		});
	});

	it('the delete event names the group as it read', async () => {
		const id = await person();
		const name = unique();
		const created = await create(inConsole(id), { de: { name } });
		groups.push(created.id);

		await run('control_groups.delete', inConsole(id), { id: created.id });
		const [event] = await events('control_group.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});
});
