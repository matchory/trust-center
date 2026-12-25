import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import {
	CursorUnknown,
	decodeCursor,
	readActivity,
	type ActivityPage,
	serializeActivityPage
} from '../../src/lib/server/rest/activity';
import { rejectionCause } from '../helpers/db';
import { awaitHorizon } from '../helpers/horizon';
import { writeAcrossDigitBoundary } from '../helpers/seq-boundary';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

describe('activity window', () => {
	it('never returns a personal column', async () => {
		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'requester', id: 'req-personal' },
			subjectType: 'document',
			subjectId: 'doc-1',
			ip: '198.51.100.7',
			ua: 'Mozilla/5.0 (a real browser string)'
		});

		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, action: 'document.downloaded' });
		const serialised = JSON.stringify(page);

		expect(serialised).not.toContain('198.51.100.7');
		expect(serialised).not.toContain('Mozilla');
		expect(serialised).not.toContain('req-personal');
		expect(page.events.some((event) => event.actorType === 'requester')).toBe(true);
	});

	it('serves a service actor as its type, without the principal id', async () => {
		const principalId = crypto.randomUUID();
		const subjectId = `doc-service-${crypto.randomUUID()}`;
		await recordEvent(db, {
			action: 'document.downloaded',
			actor: { type: 'service', id: principalId, credentialId: crypto.randomUUID() },
			subjectType: 'document',
			subjectId
		});

		await awaitHorizon(db);
		// Paged until found: other files' downloads can push this row off the first page.
		let cursor: string | null = null;
		let found: ActivityPage['events'][number] | undefined;
		do {
			const page: ActivityPage = await readActivity(db, {
				cursor: decodeCursor(cursor),
				action: 'document.downloaded',
				limit: 1000
			});
			expect(JSON.stringify(page)).not.toContain(principalId);
			found = page.events.find((event) => event.subjectId === subjectId);
			cursor = page.cursor;
		} while (!found && cursor !== null);

		expect(found?.actorType).toBe('service');
	});

	it('withholds a staff.login.denied IdP claim while the ledger keeps it', async () => {
		const marker = `denied-${crypto.randomUUID()}`;
		const claims = {
			oidcSub: `sub-${marker}`,
			email: `refused-${marker}@partner.example`,
			groups: [`grp-${marker}`],
			reason: 'no_role'
		};

		await recordEvent(db, {
			action: 'staff.login.denied',
			actor: { type: 'staff-unresolved', id: null },
			subjectId: marker,
			meta: claims
		});

		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, action: 'staff.login.denied' });
		const event = page.events.find((candidate) => candidate.subjectId === marker);
		expect(event).toBeDefined();

		// Serialised, because `meta` is spliced into the body as raw text.
		const body = serializeActivityPage({ events: [event!], cursor: page.cursor });
		expect(body).not.toContain(claims.oidcSub);
		expect(body).not.toContain(claims.email);
		expect(body).not.toContain(`grp-${marker}`);

		const published = (JSON.parse(body) as { events: { meta: Record<string, unknown> }[] })
			.events[0]!.meta;
		expect(Object.keys(published).sort()).toEqual(['reason']);
		expect(published.reason).toBe('no_role');

		const [row] = (await db.execute(sql`
			SELECT meta::text AS meta FROM audit_event WHERE subject_id = ${marker}
		`)) as unknown as { meta: string }[];
		expect(JSON.parse(row!.meta)).toEqual(claims);
	});

	it('withholds the IdP error description from a staff.login_failed event', async () => {
		const marker = `failed-${crypto.randomUUID()}`;
		await recordEvent(db, {
			action: 'staff.login_failed',
			actor: { type: 'staff-unresolved', id: null },
			subjectId: marker,
			meta: {
				reason: 'idp_error',
				error: 'access_denied',
				errorDescription: `AADSTS50105: the user ${marker}@partner.example is not assigned`
			}
		});

		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, action: 'staff.login_failed' });
		const event = page.events.find((candidate) => candidate.subjectId === marker)!;
		const published = JSON.parse(event.meta!) as Record<string, unknown>;

		expect(Object.keys(published).sort()).toEqual(['error', 'reason']);
		expect(published.error).toBe('access_denied');
	});

	it('withholds the sign-in name of an unmatched SCIM deactivation', async () => {
		const marker = `unmatched-${crypto.randomUUID()}`;
		await recordEvent(db, {
			action: 'scim_user.deactivation_unmatched',
			actor: { type: 'system', id: null },
			subjectId: marker,
			meta: { userName: `${marker}@partner.example` }
		});

		await awaitHorizon(db);
		const page = await readActivity(db, {
			cursor: null,
			action: 'scim_user.deactivation_unmatched'
		});
		const event = page.events.find((candidate) => candidate.subjectId === marker)!;
		expect(JSON.parse(event.meta!)).toEqual({});
	});

	it('delivers a row whose transaction committed after a later seq was read', async () => {
		// A slow transaction takes a low seq and commits last; a seq-only cursor would pass it for good.
		const marker = `concurrency-${crypto.randomUUID()}`;
		// A second pool, so the slow transaction is a session of its own.
		const slow = createDb(process.env.TEST_DATABASE_URL!);

		try {
			await slow.db.transaction(async (tx) => {
				await tx.execute(sql`
					INSERT INTO audit_event (actor_type, action) VALUES ('system', ${`${marker}.slow`})
				`);

				await recordEvent(db, {
					action: `${marker}.fast`,
					actor: { type: 'system', id: null }
				});

				const first = await readActivity(db, { cursor: null, action: marker });
				expect(first.events).toHaveLength(0);
			});

			await awaitHorizon(db);
			const second = await readActivity(db, { cursor: null, action: marker });
			expect(second.events.map((event) => event.action).sort()).toEqual([
				`${marker}.fast`,
				`${marker}.slow`
			]);
		} finally {
			await slow.close();
		}
	});

	it('delivers a row that commits after a page already passed a higher seq', async () => {
		// `first` is in the oldest transaction but takes the higher seq; `second` commits first with the
		// lower one, while a third holds the horizon between them.
		const marker = `late-${crypto.randomUUID()}`;
		const url = process.env.TEST_DATABASE_URL!;
		const older = createDb(url);
		const holder = createDb(url);

		let release!: () => void;
		const released = new Promise<void>((resolve) => (release = resolve));
		let holding: Promise<void> | undefined;

		try {
			await older.db.transaction(async (tx) => {
				// Assigns the transaction id now, making this the oldest of the three.
				await tx.execute(sql`SELECT pg_current_xact_id()`);

				await new Promise<void>((started) => {
					holding = holder.db.transaction(async (hold) => {
						await hold.execute(sql`SELECT pg_current_xact_id()`);
						started();
						await released;
					});
				});

				await recordEvent(db, { action: `${marker}.second`, actor: { type: 'system', id: null } });
				await tx.execute(sql`
					INSERT INTO audit_event (actor_type, action) VALUES ('system', ${`${marker}.first`})
				`);
			});

			const [first] = (await db.execute(sql`
				SELECT action, seq::text AS seq FROM audit_event
				WHERE action LIKE ${`${marker}%`} ORDER BY audit_event.seq
			`)) as unknown as { action: string }[];
			expect(first!.action).toBe(`${marker}.second`);

			const page = await readActivity(db, { cursor: null, action: marker });
			expect(page.events.map((event) => event.action)).toEqual([`${marker}.first`]);

			release();
			await holding;
			await awaitHorizon(db);

			const next = await readActivity(db, { cursor: decodeCursor(page.cursor), action: marker });
			expect(next.events.map((event) => event.action)).toEqual([`${marker}.second`]);
		} finally {
			release();
			await holding;
			await older.close();
			await holder.close();
		}
	});

	it('does not deliver an event again when a purge rewrites it', async () => {
		const marker = `purged-${crypto.randomUUID()}`;
		await recordEvent(db, {
			action: `${marker}.event`,
			actor: { type: 'system', id: null },
			ip: '198.51.100.9'
		});

		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, action: marker });
		expect(page.events).toHaveLength(1);

		await db.execute(sql`UPDATE audit_event SET ip = NULL WHERE action = ${`${marker}.event`}`);
		await awaitHorizon(db);

		const next = await readActivity(db, { cursor: decodeCursor(page.cursor), action: marker });
		expect(next.events).toEqual([]);
	});

	it('refuses a well-formed cursor that names no event, and resumes from an issued one', async () => {
		const marker = `forged-${crypto.randomUUID()}`;
		await recordEvent(db, { action: `${marker}.event`, actor: { type: 'system', id: null } });
		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, action: marker });
		const issued = decodeCursor(page.cursor)!;

		await expect(readActivity(db, { cursor: issued, action: marker })).resolves.toEqual({
			events: [],
			cursor: null
		});
		for (const forged of [
			{ ...issued, seq: issued.seq + (1n << 40n) },
			{ ...issued, xid: 1n, seq: 0n }
		]) {
			await expect(readActivity(db, { cursor: forged })).rejects.toBeInstanceOf(CursorUnknown);
		}
	});

	it('pages without repeating or skipping', async () => {
		const marker = `paging-${crypto.randomUUID()}`;
		for (let index = 0; index < 25; index++) {
			await recordEvent(db, {
				action: `${marker}.event`,
				actor: { type: 'system', id: null },
				subjectId: String(index)
			});
		}

		const seen: string[] = [];
		let cursor: string | null = null;

		for (let page = 0; page < 10; page++) {
			await awaitHorizon(db);
			const result = await readActivity(db, {
				cursor: decodeCursor(cursor),
				action: marker,
				limit: 10
			});
			if (result.events.length === 0) break;
			seen.push(...result.events.map((event) => event.subjectId!));
			cursor = result.cursor;
		}

		expect(seen).toEqual(Array.from({ length: 25 }, (_, index) => String(index)));
	});

	it('pages one transaction across a power of ten in seq without skipping', async () => {
		// `seq` is projected as text: an unqualified ORDER BY sorts '1000' before '990'.
		const marker = `boundary-${crypto.randomUUID()}`;
		const written = await writeAcrossDigitBoundary(db, `${marker}.event`);

		const seen: string[] = [];
		let cursor: string | null = null;
		for (let page = 0; page < 10; page++) {
			await awaitHorizon(db);
			const result = await readActivity(db, {
				cursor: decodeCursor(cursor),
				action: marker,
				limit: 7
			});
			if (result.events.length === 0) break;
			seen.push(...result.events.map((event) => event.seq));
			cursor = result.cursor;
		}

		expect(seen).toEqual(written);
	});

	it('publishes a high-precision jsonb number without corrupting it', async () => {
		// The driver parses jsonb numbers into doubles, so `meta` must stay text to keep its digits.
		const action = `precision-${crypto.randomUUID()}`;
		await db.execute(sql`
			INSERT INTO audit_event (actor_type, action, meta)
			VALUES ('system', ${action}, ${'{"amount":1234567890123456789,"d":0.1234567890123456789}'}::jsonb)
		`);

		await awaitHorizon(db);
		const body = serializeActivityPage(await readActivity(db, { cursor: null, action }));

		expect(body).toContain('1234567890123456789');
		expect(body).toContain('0.1234567890123456789');
		expect(body).not.toContain('1234567890123456800');
		const parsed = JSON.parse(body) as { events: { meta: unknown }[] };
		expect(typeof parsed.events[0]!.meta).toBe('object');
	});

	it('serialises an empty page as JSON, not as undefined', () => {
		expect(serializeActivityPage({ events: [], cursor: null })).toBe('{"events":[],"cursor":null}');
	});

	it('clamps a limit above the cap rather than refusing it', async () => {
		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, limit: 100_000 });
		expect(page.events.length).toBeLessThanOrEqual(500);
	});
});

describe('audit_event_xid', () => {
	it('records the inserting transaction, the same id as xmin', async () => {
		const marker = `xid-${crypto.randomUUID()}`;
		await recordEvent(db, { action: marker, actor: { type: 'system', id: null } });

		const [row] = (await db.execute(sql`
			SELECT x.xid::text AS xid, e.xmin::text AS xmin
			FROM audit_event e JOIN audit_event_xid x ON x.seq = e.seq
			WHERE e.action = ${marker}
		`)) as unknown as { xid: string; xmin: string }[];

		expect(row!.xid).toBe(row!.xmin);
	});

	it('refuses a row written directly, and any change to one', async () => {
		const marker = `xid-${crypto.randomUUID()}`;
		await recordEvent(db, { action: marker, actor: { type: 'system', id: null } });
		const [row] = (await db.execute(sql`
			SELECT seq::text AS seq FROM audit_event WHERE action = ${marker}
		`)) as unknown as { seq: string }[];
		const seq = BigInt(row!.seq);

		expect(
			await rejectionCause(
				db.execute(sql`INSERT INTO audit_event_xid (xid, seq) VALUES (1, ${seq})`)
			)
		).toContain('written only by the insert trigger');
		expect(
			await rejectionCause(db.execute(sql`UPDATE audit_event_xid SET xid = 1 WHERE seq = ${seq}`))
		).toContain('append-only');
		expect(
			await rejectionCause(db.execute(sql`DELETE FROM audit_event_xid WHERE seq = ${seq}`))
		).toContain('append-only');
		expect(await rejectionCause(db.execute(sql`TRUNCATE audit_event_xid`))).toContain(
			'append-only'
		);
	});
});

describe('action filter', () => {
	it('reads an underscore literally, not as "any character"', async () => {
		const marker = `filter-${crypto.randomUUID().slice(0, 8)}`;
		for (const infix of ['_a', '-a']) {
			await recordEvent(db, {
				action: `${marker}${infix}.event`,
				actor: { type: 'system', id: null },
				subjectId: infix
			});
		}

		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, action: `${marker}_a` });

		expect(page.events.map((event) => event.subjectId)).toEqual(['_a']);
	});

	it('does not let a wildcard in the parameter widen the match', async () => {
		const marker = `filter-${crypto.randomUUID().slice(0, 8)}`;
		await recordEvent(db, {
			action: `${marker}.event`,
			actor: { type: 'system', id: null }
		});

		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, action: `%${marker}` });

		expect(page.events).toEqual([]);
	});
});
