import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { consumeSignInLink } from '../../src/lib/server/access/verify';
import { recordAnswersViewed } from '../../src/lib/server/access/your-answers';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	requester,
	requesterSession,
	staffUser
} from '../../src/lib/server/db/schema';
import { recordDownload } from '../../src/lib/server/delivery/serve';
import { issueMagicLink } from '../../src/lib/server/identity/magic-link';
import {
	createRequesterSession,
	requestSignInLink,
	signInRequester,
	signOutRequester,
	upsertRequester
} from '../../src/lib/server/identity/requester';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { purgeRequester } from '../../src/lib/server/purge';
import { nullStorage } from '../helpers/auditsink';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedAgreement, seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;
let staffUserId: string;
const people: string[] = [];
const agreements: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL!;
	({ db, close } = createDb(url));
	staffUserId = await seedStaff(db);
	Object.assign(process.env, {
		DATABASE_URL: url,
		BASE_URL: 'https://trust.example.test',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.test',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
});

afterAll(async () => {
	await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.requesterId, people));
	await db.delete(ndaTemplateVersion).where(inArray(ndaTemplateVersion.templateId, agreements));
	await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, agreements));
	await db.delete(requester).where(inArray(requester.id, people));
	await db.delete(staffUser).where(eq(staffUser.id, staffUserId));
	await close();
});

interface Person {
	id: string;
	email: string;
	token: string;
	link: string;
	/** Of this person alone, so that an event without their id is still found. */
	ua: string;
}

async function person(): Promise<Person> {
	const email = `raced-${randomUUID()}@acme.example`;
	const { id } = await upsertRequester(db, { email, name: 'Raced', company: 'Acme', locale: 'en' });
	people.push(id);
	const { token } = await createRequesterSession(db, { requesterId: id, ttlHours: 1 });
	const { token: link } = await issueMagicLink(db, {
		purpose: 'sign_in',
		ttlMinutes: 60,
		requesterId: id
	});
	return { id, email, token, link, ua: `browser-${id}` };
}

const ACTS: Record<string, (db: Db, someone: Person) => Promise<unknown>> = {
	'asks for a sign-in link': (db, { email, ua }) =>
		requestSignInLink(db, { email, origin: { ua } }),
	'follows a sign-in link': (db, { link, ua }) =>
		consumeSignInLink(db, { token: link, ip: null, ua }),
	'signs in': (db, { id, ua }) => signInRequester(db, { requesterId: id, ttlHours: 1, ua }),
	'signs out': (db, { id, token, ua }) =>
		signOutRequester(db, { token, requesterId: id, origin: { ua } }),
	'reads the answers': (db, { id, ua }) =>
		recordAnswersViewed(db, {
			requesterId: id,
			ip: null,
			ua,
			answerCount: 1,
			locale: 'en',
			tiers: ['request']
		}),
	'downloads a document': (db, { id, ua }) =>
		recordDownload(
			db,
			{
				fileId: randomUUID(),
				documentId: randomUUID(),
				audit: { locale: 'en', version: 1, sha256: 'a'.repeat(64), tier: 'request' }
			},
			{ requesterId: id, ip: null, ua, watermarked: true }
		),
	'accepts an agreement': async (db, { id, ua }) => {
		const { templateId, versionId, sha256 } = await seedAgreement(db, {
			slug: `raced-${randomUUID().slice(0, 8)}`,
			locales: ['en']
		});
		agreements.push(templateId);
		return recordAcceptance(db, {
			requesterId: id,
			versionId,
			typedName: 'Raced',
			sha256,
			ip: null,
			ua,
			locales: ['en']
		});
	}
};

const purge = (handle: Db, requesterId: string) =>
	purgeRequester(handle, { requesterId, staffUserId, ip: null, storage: nullStorage });

/** Opens `first`, starts `second` beside it, and goes on once `second` had the time to go wrong. */
async function overlap<T>(
	first: (tx: Db) => Promise<unknown>,
	second: () => Promise<T>,
	then: (tx: Db) => Promise<unknown> = async () => {}
): Promise<T | Error> {
	let pending: Promise<T | Error>;
	await db.transaction(async (tx) => {
		await first(tx);
		pending = second().catch((cause: Error) => cause);
		await new Promise((resolve) => setTimeout(resolve, 300));
		await then(tx);
	});
	return pending!;
}

const sessionsOf = (someone: Person) =>
	db.$count(requesterSession, eq(requesterSession.requesterId, someone.id));

async function eventsNaming(someone: Person): Promise<unknown[]> {
	const rows = await db.execute(
		sql`SELECT action FROM audit_event WHERE audit_event::text LIKE ${`%${someone.id}%`}`
	);
	return [...rows];
}

it.each(Object.keys(ACTS))(
	'records nothing of a person who %s during the erasure',
	async (name) => {
		const someone = await person();
		await overlap(
			(tx) => purge(tx, someone.id),
			() => ACTS[name]!(db, someone)
		);

		expect(await eventsNaming(someone)).toEqual([]);
		expect(await db.$count(ndaAcceptance, eq(ndaAcceptance.requesterId, someone.id))).toBe(0);
		expect(await sessionsOf(someone)).toBe(0);
	}
);

it.each(Object.keys(ACTS))(
	'clears what a person who %s just before leaves behind',
	async (name) => {
		const someone = await person();
		await overlap(
			(tx) => ACTS[name]!(tx, someone),
			() => purge(db, someone.id)
		);

		const [after] = await db.select().from(requester).where(eq(requester.id, someone.id));
		expect(after!.purgedAt).not.toBeNull();
		expect(await eventsNaming(someone)).toEqual([]);
		expect(await sessionsOf(someone)).toBe(0);
	}
);

it.each(Object.keys(ACTS))(
	'does not deadlock with a person who %s once the erasure has begun',
	async (name) => {
		const someone = await person();
		const outcome = await overlap(
			(tx) =>
				tx
					.select({ id: requester.id })
					.from(requester)
					.where(eq(requester.id, someone.id))
					.for('update'),
			() => ACTS[name]!(db, someone),
			(tx) => purge(tx, someone.id)
		);

		expect((outcome as { cause?: { code?: string } } | null)?.cause?.code).toBeUndefined();
		expect(await eventsNaming(someone)).toEqual([]);
		expect(await sessionsOf(someone)).toBe(0);
	}
);

it('erases people while they sign in, many at once', async () => {
	const signIn = async ({ id, link, ua }: Person) => {
		const signedIn = await consumeSignInLink(db, { token: link, ip: null, ua });
		if (signedIn) await signInRequester(db, { requesterId: id, ttlHours: 1, ua });
	};

	for (let round = 0; round < 40; round++) {
		const crowd = await Promise.all(Array.from({ length: 5 }, person));
		await Promise.all(
			crowd.flatMap((someone, i) =>
				(round + i) % 2 === 0
					? [purge(db, someone.id), signIn(someone)]
					: [signIn(someone), purge(db, someone.id)]
			)
		);
		for (const someone of crowd) {
			expect(await eventsNaming(someone)).toEqual([]);
			expect(await sessionsOf(someone)).toBe(0);
		}
	}
}, 60_000);

it('erases a person once when two members of staff do it at the same moment', async () => {
	const someone = await person();
	const erasures = () => db.$count(auditEvent, eq(auditEvent.action, 'requester.purged'));
	const before = await erasures();
	let erasedAt: Date | null = null;

	const { actions } =
		await import('../../src/routes/(admin)/admin/requesters/[id=uuid]/+page.server');
	const event = fakeRequestEvent({
		params: { id: someone.id },
		locals: { locale: 'en', staff: { id: staffUserId } } as never
	});
	const second = await overlap(
		async (tx) => {
			await purge(tx, someone.id);
			const [row] = await tx.select().from(requester).where(eq(requester.id, someone.id));
			erasedAt = row!.purgedAt;
		},
		async () => (actions.purge as (event: unknown) => Promise<unknown>)(event)
	);

	expect(second).toMatchObject({ status: 409, data: { field: 'requester', message: 'purged' } });
	expect(await erasures()).toBe(before + 1);
	const [after] = await db.select().from(requester).where(eq(requester.id, someone.id));
	expect(after!.purgedAt).toEqual(erasedAt);
});
