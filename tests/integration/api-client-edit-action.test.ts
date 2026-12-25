import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApiClients } from '../helpers/api-client';
import { useTestConfig } from '../helpers/config';
import { dbModules } from '../helpers/ops';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';
import type { Scope } from '../../src/lib/scopes';

const STALE = { status: 409, data: { field: 'expectedUpdatedAt', message: 'stale' } };

let staffId: string;
const created: string[] = [];

beforeAll(async () => {
	useTestConfig();
	staffId = await seedStaff((await dbModules()).db);
});

afterAll(async () => {
	const { db, schema } = await dbModules();
	await deleteApiClients(db, created);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const store = () => import('../../src/lib/server/service-principals/store');

async function newClient(scopes: Scope[]): Promise<string> {
	const { id } = await (
		await store()
	).createPrincipal((await dbModules()).db, {
		name: 'CRM sync',
		description: '',
		scopes,
		labelIds: [],
		byStaffId: staffId
	});
	created.push(id);
	return id;
}

const stored = async (id: string) => (await store()).getPrincipal((await dbModules()).db, id);

async function openEditor(id: string) {
	const { load, actions } =
		await import('../../src/routes/(admin)/admin/api-clients/[id=uuid]/edit/+page.server');
	const locals = { staff: { id: staffId, role: 'admin' }, locale: 'de' } as never;
	const { principal } = (await load(fakeRequestEvent({ params: { id }, locals }) as never)) as {
		principal: { name: string; description: string; scopes: Scope[]; updatedAt?: Date };
	};

	return (change: { name?: string; scopes?: Scope[] } = {}) => {
		const values = { ...principal, ...change };
		const form = new FormData();
		form.set('expectedUpdatedAt', principal.updatedAt?.toISOString() ?? '');
		form.set('name', values.name);
		form.set('description', values.description);
		for (const scope of values.scopes) form.append('scopes', scope);

		const event = fakeRequestEvent({ params: { id }, locals });
		const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
		return (actions.update as (event: unknown) => Promise<unknown>)({ ...event, request });
	};
}

const SAVED = { status: 303 };

describe('saving an API client', () => {
	it('is refused when its scopes changed since the page was opened', async () => {
		const id = await newClient(['content:read', 'content:write']);
		const [mine, theirs] = [await openEditor(id), await openEditor(id)];

		await expect(theirs({ scopes: ['content:read'] })).rejects.toMatchObject(SAVED);
		expect(await mine({ name: 'Renamed' })).toMatchObject(STALE);
		expect(await stored(id)).toMatchObject({ name: 'CRM sync', scopes: ['content:read'] });
	});

	it('says so before it asks to confirm a scope that somebody else removed', async () => {
		const id = await newClient(['content:read', 'content:publish']);
		const [mine, theirs] = [await openEditor(id), await openEditor(id)];

		await expect(theirs({ scopes: ['content:read'] })).rejects.toMatchObject(SAVED);
		expect(await mine({ name: 'Renamed' })).toMatchObject(STALE);
	});

	it('lets one of two simultaneous saves through', async () => {
		const id = await newClient(['content:read']);
		const [mine, theirs] = [await openEditor(id), await openEditor(id)];
		const results = await Promise.allSettled([mine({ name: 'Mine' }), theirs({ name: 'Theirs' })]);

		expect(results.map((result) => result.status).toSorted()).toEqual(['fulfilled', 'rejected']);
		expect(results.find((result) => result.status === 'fulfilled')).toMatchObject({ value: STALE });
	});

	it('goes through again after a reload', async () => {
		const id = await newClient(['content:read']);
		await expect((await openEditor(id))({ name: 'One' })).rejects.toMatchObject(SAVED);
		await expect((await openEditor(id))({ name: 'Two' })).rejects.toMatchObject(SAVED);
		expect(await stored(id)).toMatchObject({ name: 'Two' });
	});
});
