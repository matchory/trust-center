import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ICO_1PX, PNG_1PX } from '../helpers/images';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

const lookup = vi.hoisted(() => ({
	answer: { logo: null, reason: 'none' } as
		| { logo: { bytes: Uint8Array; contentType: string } }
		| { logo: null; reason: 'none' | 'failed' },
	asked: [] as string[]
}));

vi.mock('../../src/lib/server/content/vendor-logo', async (importOriginal) => ({
	...(await importOriginal<object>()),
	fetchVendorLogo: async (domain: string) => {
		lookup.asked.push(domain);
		return lookup.answer;
	}
}));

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'subprocessor-logo-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { getStorage } = await import('../../src/lib/server/storage');
	return { db: getDb(), schema, getOperation, runOperation, getStorage };
}

const PNG = PNG_1PX;
const ICO = ICO_1PX;
const SVG = new TextEncoder().encode(
	'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

const staff: string[] = [];
const subprocessors: string[] = [];
const grants: string[] = [];
const clients: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	if (subprocessors.length > 0) {
		await db.delete(schema.subprocessor).where(inArray(schema.subprocessor.id, subprocessors));
	}
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	if (clients.length > 0) {
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (staff.length > 0) {
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
	}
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

type Row = {
	id: string;
	slug: string;
	name: string;
	legalEntity: string;
	country: string;
	region: string;
	domain: string | null;
	logo: { url: string; contentType: string; source: string } | null;
	updatedAt: string;
	published: boolean;
};

async function newSubprocessor(actor: Actor, domain?: string): Promise<Row> {
	const row = (await run('subprocessors.create', actor, {
		name: 'Acme',
		legalEntity: 'Acme GmbH',
		country: 'DE',
		region: 'EU',
		...(domain !== undefined && { domain }),
		translations: { de: { purpose: 'Hosting', dataCategories: 'Alles' } }
	})) as Row;
	subprocessors.push(row.id);
	return row;
}

const updateInput = (row: Row, overrides: Record<string, unknown> = {}) => ({
	id: row.id,
	expectedUpdatedAt: row.updatedAt,
	slug: row.slug,
	name: row.name,
	legalEntity: row.legalEntity,
	country: row.country,
	region: row.region,
	domain: row.domain,
	published: row.published,
	hostingProvider: null,
	dpaUrl: null,
	startedAt: null,
	endedAt: null,
	ownerStaffId: null,
	reviewIntervalDays: null,
	...overrides
});

async function storedKey(id: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.select({ key: schema.subprocessor.logoStorageKey })
		.from(schema.subprocessor)
		.where(eq(schema.subprocessor.id, id));
	return row?.key ?? null;
}

async function exists(key: string) {
	const { getStorage } = await modules();
	try {
		await getStorage().stream(key);
		return true;
	} catch {
		return false;
	}
}

async function storedObjects() {
	const { getStorage } = await modules();
	const keys: string[] = [];
	for await (const { key } of getStorage().list()) keys.push(key);
	return keys.sort();
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

async function serve(id: string, opts: { query?: string; staff?: boolean } = {}) {
	const { GET } = await import('../../src/routes/api/subprocessors/[id=uuid]/logo/+server');
	return GET(
		fakeRequestEvent({
			params: { id },
			url: `https://trust.example.com/api/subprocessors/${id}/logo${opts.query ?? ''}`,
			locals: opts.staff ? ({ staff: { id: 'x' } } as never) : {}
		}) as never
	);
}

describe('a subprocessor domain', () => {
	it('is stored on create and update, and refused when it is not a hostname', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id), 'acme.example');
		expect(created.domain).toBe('acme.example');

		for (const domain of ['https://acme.example', '10.0.0.1', 'localhost', 'acme.example/x']) {
			expect(
				await caught(run('subprocessors.update', inConsole(id), updateInput(created, { domain }))),
				domain
			).toMatchObject({ code: 'invalid', field: 'domain' });
		}
		const updated = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(created, { domain: 'www.acme.example' })
		)) as Row;
		expect(updated.domain).toBe('www.acme.example');
		const [event] = await events('subprocessor.updated', created.id);
		expect(event?.meta).toMatchObject({ domain: 'www.acme.example' });
	});

	it('an agent sets it on a published subprocessor without waiting', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newSubprocessor(inConsole(id));
		const published = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as Row;
		const updated = (await run(
			'subprocessors.update',
			agent,
			updateInput(published, { domain: 'acme.example' })
		)) as Row;
		expect(updated.domain).toBe('acme.example');
	});
});

describe('subprocessors.set_logo', () => {
	it('stores the bytes with the type read from them, and the route serves them', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		const updated = (await run('subprocessors.set_logo', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			logo: { contentBase64: base64(ICO), source: 'fetched' }
		})) as Row;

		expect(updated.logo).toMatchObject({ contentType: 'image/x-icon', source: 'fetched' });
		expect(updated.logo!.url).toMatch(
			new RegExp(`^/api/subprocessors/${created.id}/logo\\?v=[0-9a-f]{12}$`)
		);
		expect(JSON.stringify(updated)).not.toContain((await storedKey(created.id))!);
		const [event] = await events('subprocessor.logo_set', created.id);
		expect(event?.meta).toMatchObject({
			name: 'Acme',
			contentType: 'image/x-icon',
			source: 'fetched',
			sha256: expect.stringMatching(/^[0-9a-f]{64}$/)
		});

		await expect(serve(created.id)).rejects.toMatchObject({ status: 404 });
		const forStaff = await serve(created.id, { staff: true });
		expect(forStaff.headers.get('cache-control')).toBe('private, no-cache');
		expect(new Uint8Array(await forStaff.arrayBuffer())).toEqual(ICO);

		const published = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(updated, { published: true })
		)) as Row;
		expect(published.published).toBe(true);
		const version = updated.logo!.url.split('?')[1]!;
		const current = await serve(created.id, { query: `?${version}` });
		expect(current.headers.get('content-type')).toBe('image/x-icon');
		expect(current.headers.get('x-content-type-options')).toBe('nosniff');
		expect(current.headers.get('content-security-policy')).toContain('sandbox');
		expect(current.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
		expect(
			(await serve(created.id, { query: '?v=000000000000' })).headers.get('cache-control')
		).toBe('public, max-age=60');
	});

	it('refuses an SVG and stores nothing', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		const before = await storedObjects();
		expect(
			await caught(
				run('subprocessors.set_logo', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					logo: { contentBase64: base64(SVG) }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'logo' });
		expect(await storedKey(created.id)).toBeNull();
		expect(await storedObjects()).toEqual(before);
	});

	it('refuses bytes that are no image, or too many, and stores nothing', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		const before = await storedObjects();
		for (const bytes of [
			new TextEncoder().encode('<html></html>'),
			new Uint8Array(512 * 1024 + 1).fill(0x89)
		]) {
			expect(
				await caught(
					run('subprocessors.set_logo', inConsole(id), {
						id: created.id,
						expectedUpdatedAt: created.updatedAt,
						logo: { contentBase64: base64(bytes) }
					})
				)
			).toMatchObject({ code: 'invalid', field: 'logo' });
		}
		expect(await storedKey(created.id)).toBeNull();
		expect(await events('subprocessor.logo_set', created.id)).toEqual([]);
		expect(await storedObjects()).toEqual(before);
	});

	it('a replaced logo and a removed one leave storage once the write commits', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		const first = (await run('subprocessors.set_logo', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			logo: { contentBase64: base64(PNG) }
		})) as Row;
		const firstKey = (await storedKey(created.id))!;

		const second = (await run('subprocessors.set_logo', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: first.updatedAt,
			logo: { contentBase64: base64(ICO) }
		})) as Row;
		const secondKey = (await storedKey(created.id))!;
		expect(second.logo!.url).not.toBe(first.logo!.url);
		expect(await exists(firstKey)).toBe(false);
		expect(await exists(secondKey)).toBe(true);

		const removed = (await run('subprocessors.set_logo', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: second.updatedAt,
			logo: null
		})) as Row;
		expect(removed.logo).toBeNull();
		expect(await exists(secondKey)).toBe(false);
		expect(await events('subprocessor.logo_removed', created.id)).toHaveLength(1);

		const again = (await run('subprocessors.set_logo', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: removed.updatedAt,
			logo: null
		})) as Row;
		expect(again.updatedAt).toBe(removed.updatedAt);
		expect(await events('subprocessor.logo_removed', created.id)).toHaveLength(1);
	});

	it('the logo it already has is no change, leaves no second object, and never waits', async () => {
		const { db, schema } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		const first = (await run('subprocessors.set_logo', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			logo: { contentBase64: base64(PNG) }
		})) as Row;
		await db
			.update(schema.subprocessor)
			.set({ published: true })
			.where(eq(schema.subprocessor.id, created.id));
		const before = await storedObjects();
		const again = {
			id: created.id,
			expectedUpdatedAt: first.updatedAt,
			logo: { contentBase64: base64(PNG) }
		};
		await setReviewedTypes(db, ['subprocessors']);
		try {
			for (const actor of [inConsole(id), await agentOf(id)]) {
				expect(await run('subprocessors.set_logo', actor, again)).toMatchObject({
					updatedAt: first.updatedAt,
					logo: first.logo
				});
			}
		} finally {
			await setReviewedTypes(db, []);
		}
		expect(await storedObjects()).toEqual(before);
		expect(await events('subprocessor.logo_set', created.id)).toHaveLength(1);
	});

	it('a stale version or a missing subprocessor is refused and leaves no object behind', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		await run('subprocessors.update', inConsole(id), updateInput(created, { region: 'Moved' }));
		const before = await storedObjects();
		const setLogo = (subprocessorId: string) =>
			caught(
				run('subprocessors.set_logo', inConsole(id), {
					id: subprocessorId,
					expectedUpdatedAt: created.updatedAt,
					logo: { contentBase64: base64(PNG) }
				})
			);
		expect(await setLogo(created.id)).toMatchObject({
			code: 'conflict',
			field: 'expectedUpdatedAt'
		});
		expect(await setLogo(randomUUID())).toMatchObject({ code: 'not_found' });
		expect(await storedKey(created.id)).toBeNull();
		expect(await storedObjects()).toEqual(before);
	});

	it('deleting the subprocessor removes its logo from storage', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		await run('subprocessors.set_logo', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			logo: { contentBase64: base64(PNG) }
		});
		const key = (await storedKey(created.id))!;
		await run('subprocessors.delete', inConsole(id), { id: created.id });
		expect(await exists(key)).toBe(false);
	});

	it('an agent sets one freely, and under review it waits on a published subprocessor', async () => {
		const { db, schema } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		const created = await newSubprocessor(inConsole(id));
		const set = (await run('subprocessors.set_logo', agent, {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			logo: { contentBase64: base64(PNG) }
		})) as Row;
		expect(set.logo?.source).toBe('uploaded');

		const published = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(set, { published: true })
		)) as Row;
		await setReviewedTypes(db, ['subprocessors']);
		try {
			expect(
				await caught(
					run('subprocessors.set_logo', agent, {
						id: created.id,
						expectedUpdatedAt: published.updatedAt,
						logo: { contentBase64: base64(Buffer.from('<svg/>')) }
					})
				)
			).toMatchObject({ code: 'invalid' });
			const refusal = (await caught(
				run('subprocessors.set_logo', agent, {
					id: created.id,
					expectedUpdatedAt: published.updatedAt,
					logo: null
				})
			)) as { code: string; pendingActionId: string };
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			const [waiting] = await db
				.select({ description: schema.pendingAction.description })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.description).toMatch(/^Remove the logo of the published subprocessor /);
			expect(await storedKey(created.id)).not.toBeNull();

			const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
			await confirmPendingAction(db, {
				id: refusal.pendingActionId,
				staffId: id,
				via: 'console'
			});
			expect(await storedKey(created.id)).toBeNull();
			const now = (await run('subprocessors.get', inConsole(id), { id: created.id })) as Row;
			const again = (await run('subprocessors.set_logo', agent, {
				id: created.id,
				expectedUpdatedAt: now.updatedAt,
				logo: null
			})) as Row;
			expect(again.updatedAt).toBe(now.updatedAt);
		} finally {
			await setReviewedTypes(db, []);
		}
	});
});

describe('the console logo lookup', () => {
	async function post(body: unknown, staffId: string) {
		const { POST } = await import('../../src/routes/(admin)/admin/subprocessors/logo/+server');
		return POST({
			request: new Request('https://trust.example.com/de/admin/subprocessors/logo', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body)
			}),
			locals: { staff: { id: staffId } }
		} as never);
	}

	it('refuses what is not a domain without asking anyone', async () => {
		const id = await person();
		lookup.asked.length = 0;
		for (const domain of ['https://acme.example/', '127.0.0.1', 'localhost', 42]) {
			const response = await post({ domain }, id);
			expect(response.status, String(domain)).toBe(400);
			expect(await response.json()).toEqual({ reason: 'domain' });
		}
		expect(lookup.asked).toEqual([]);
	});

	it('answers the image for preview, under the stored-bytes policy, and stores nothing', async () => {
		const id = await person();
		lookup.answer = { logo: { bytes: PNG, contentType: 'image/png' } };
		const response = await post({ domain: 'Acme.Example' }, id);
		expect(response.status).toBe(200);
		expect(lookup.asked.at(-1)).toBe('acme.example');
		expect(response.headers.get('content-type')).toBe('image/png');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('content-security-policy')).toContain('sandbox');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);

		lookup.answer = { logo: null, reason: 'none' };
		const none = await post({ domain: 'acme.example' }, id);
		expect(none.status).toBe(404);
		expect(await none.json()).toEqual({ reason: 'not-found' });

		lookup.answer = { logo: null, reason: 'failed' };
		const failed = await post({ domain: 'acme.example' }, id);
		expect(failed.status).toBe(502);
		expect(await failed.json()).toEqual({ reason: 'failed' });
	});

	it('is limited per person', async () => {
		const { LOGO_FETCH_LIMIT } = await import('../../src/lib/server/content/vendor-logo');
		const id = await person();
		const other = await person();
		lookup.answer = { logo: null, reason: 'none' };
		for (let call = 0; call < LOGO_FETCH_LIMIT; call += 1) {
			expect((await post({ domain: 'acme.example' }, id)).status).toBe(404);
		}
		const refused = await post({ domain: 'acme.example' }, id);
		expect(refused.status).toBe(429);
		expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
		expect((await post({ domain: 'acme.example' }, other)).status).toBe(404);
	});
});

describe('the logo route follows the portal list', () => {
	it('a published subprocessor the portal does not list keeps its logo private', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		await db
			.delete(schema.subprocessorTranslation)
			.where(eq(schema.subprocessorTranslation.subprocessorId, created.id));
		const current = (await run('subprocessors.get', inConsole(id), { id: created.id })) as Row;
		const set = (await run('subprocessors.set_logo', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: current.updatedAt,
			logo: { contentBase64: base64(PNG) }
		})) as Row;
		await run('subprocessors.update', inConsole(id), updateInput(set, { published: true }));

		await expect(serve(created.id)).rejects.toMatchObject({ status: 404 });
		expect((await serve(created.id, { staff: true })).headers.get('cache-control')).toBe(
			'private, no-cache'
		);
	});
});
