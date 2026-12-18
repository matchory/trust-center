import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * The review setting on the Agents page: an admin's to see and change, saved
 * whole and audited when it moves, and the text an item under review would get
 * shown beside the request.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'agents-review-action-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const review = await import('../../src/lib/server/ops/review');
	const { createPendingAction } = await import('../../src/lib/server/ops/pending');
	const page = await import('../../src/routes/(admin)/admin/agents/+page.server');
	return { db: getDb(), schema, review, createPendingAction, page };
}

const staff: string[] = [];
let grantId: string;
let clientId: string;

async function staffMember(role: 'admin' | 'approver') {
	const { db, schema } = await modules();
	const id = await seedStaff(db);
	await db.update(schema.staffUser).set({ role }).where(eq(schema.staffUser.id, id));
	staff.push(id);
	return { id, role };
}

beforeAll(async () => {
	const { db, schema } = await modules();
	const owner = await staffMember('approver');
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
	clientId = client!.id;
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: owner.id,
			clientId,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'approver'
		})
		.returning({ id: schema.oauthGrant.id });
	grantId = grant!.id;
});

afterEach(async () => {
	const { db, review } = await modules();
	await review.setReviewedTypes(db, []);
});

afterAll(async () => {
	const { db, schema } = await modules();
	await db.delete(schema.setting).where(eq(schema.setting.key, 'agents.review'));
	await db.delete(schema.pendingAction).where(eq(schema.pendingAction.grantId, grantId));
	await db.delete(schema.oauthGrant).where(eq(schema.oauthGrant.id, grantId));
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, clientId));
	await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

async function save(as: { id: string; role: string }, types: string[]) {
	const { page } = await modules();
	const form = new FormData();
	for (const type of types) form.append('review', type);
	const event = fakeRequestEvent({ params: {}, locals: { staff: as } as never });
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	try {
		return await (page.actions.review as (event: unknown) => Promise<unknown>)({
			...event,
			request
		});
	} catch (thrown) {
		return thrown as { status: number };
	}
}

async function load(as: { id: string; role: string }) {
	const { page } = await modules();
	return (await (page.load as (event: unknown) => Promise<unknown>)(
		fakeRequestEvent({ params: {}, locals: { staff: as } as never })
	)) as {
		review: { types: string[]; reviewed: string[] } | null;
		pending: { id: string; translations: unknown }[];
	};
}

async function eventsBy(actorId: string) {
	const { db, schema } = await modules();
	return db
		.select({ meta: schema.auditEvent.meta })
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.action, 'settings.agents.review_set'),
				eq(schema.auditEvent.actorId, actorId)
			)
		);
}

describe('the review setting on the Agents page', () => {
	it('an admin saves it whole, and each change is audited once', async () => {
		const { db, review } = await modules();
		const admin = await staffMember('admin');

		expect(await save(admin, ['updates', 'controls'])).toEqual({ reviewSaved: true });
		expect(await review.reviewedTypes(db)).toEqual(['controls', 'updates']);
		expect((await load(admin)).review?.reviewed).toEqual(['controls', 'updates']);

		// The same set again is no change, and the log records none.
		await save(admin, ['controls', 'updates']);
		await save(admin, []);
		expect(await review.reviewedTypes(db)).toEqual([]);
		expect((await eventsBy(admin.id)).map((event) => event.meta)).toEqual([
			{ review: ['controls', 'updates'] },
			{ review: [] }
		]);
	});

	it('is refused to anyone else, who does not see it', async () => {
		const { db, review } = await modules();
		const approver = await staffMember('approver');

		expect(await save(approver, ['controls'])).toMatchObject({ status: 403 });
		expect(await review.reviewedTypes(db)).toEqual([]);
		expect((await load(approver)).review).toBeNull();
	});

	it('refuses a type it does not know', async () => {
		const { db, review } = await modules();
		const admin = await staffMember('admin');

		expect(await save(admin, ['controls', 'branding'])).toMatchObject({ status: 400 });
		expect(await review.reviewedTypes(db)).toEqual([]);
	});

	it('shows the text a pending change under review would write', async () => {
		const { db, createPendingAction } = await modules();
		const admin = await staffMember('admin');
		const id = await createPendingAction(db, {
			grantId,
			operation: 'controls.set_translations',
			input: {
				id: randomUUID(),
				expectedUpdatedAt: new Date().toISOString(),
				translations: { en: { title: 'MFA', description: '<b>planted</b>' }, de: { title: ' ' } }
			},
			description: 'Change the text of the published control “MFA” in en'
		});

		const { pending } = await load(admin);
		expect(pending.find((action) => action.id === id)?.translations).toEqual([
			{ locale: 'en', field: 'title', text: 'MFA' },
			{ locale: 'en', field: 'description', text: '<b>planted</b>' }
		]);
	});
});
