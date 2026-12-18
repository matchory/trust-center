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
} from '../../src/lib/server/api/activity';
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
		// The actor's *type* is exposed; its id is not (spec §7.2).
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
		// Paged until found: other files' downloads share the action, and under a
		// shuffle enough of them sort ahead to push this row off the first page.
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

	// The same doctrine as the test above, one column further in. `ip`, `ua` and
	// `actor_id` are withheld because they are personal *columns*; these keys are
	// withheld because they are personal *values* inside a column that is
	// otherwise published verbatim. The write stays — an access review needs the
	// IdP claims of a login it refused, and the ledger cannot be corrected
	// afterwards — so the withhold is in the projection, not at the call site
	// (spec §7.2, §12.4; `WITHHELD_META_KEYS`).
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

		// Serialised, because `meta` is spliced into the body as raw text rather
		// than re-encoded: the assertion has to be against what a consumer
		// actually receives.
		const body = serializeActivityPage({ events: [event!], cursor: page.cursor });
		expect(body).not.toContain(claims.oidcSub);
		expect(body).not.toContain(claims.email);
		expect(body).not.toContain(`grp-${marker}`);

		const published = (JSON.parse(body) as { events: { meta: Record<string, unknown> }[] })
			.events[0]!.meta;
		expect(Object.keys(published).sort()).toEqual(['reason']);
		// Per key, not per action: withholding three keys must not blank the
		// event, or a consumer loses the fact that a login was refused at all.
		expect(published.reason).toBe('no_role');

		// And the ledger still has all three, which is the whole point of
		// withholding at the read rather than at the write.
		const [row] = (await db.execute(sql`
			SELECT meta::text AS meta FROM audit_event WHERE subject_id = ${marker}
		`)) as unknown as { meta: string }[];
		expect(JSON.parse(row!.meta)).toEqual(claims);
	});

	it('withholds the IdP error description from a staff.login_failed event', async () => {
		// Free text from the identity provider, unbounded and unreviewed; several
		// IdPs put the attempted account identifier in it.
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
		// The error *code* stays: it is a fixed IdP vocabulary, and it is what a
		// consumer alerting on a login-failure burst needs to classify one.
		expect(published.error).toBe('access_denied');
	});

	it('delivers a row whose transaction committed after a later seq was read', async () => {
		// The whole reason the cursor is (xmin, seq) and not seq (spec §7.1.1).
		// A slow transaction takes a low seq and commits last; a seq-only cursor
		// advances past it and never comes back.
		const marker = `concurrency-${crypto.randomUUID()}`;
		// A second pool, so the slow transaction is a genuinely separate session.
		// `db.transaction` rather than a raw `BEGIN`: postgres-js refuses that on
		// a pooled connection (UNSAFE_TRANSACTION), because the BEGIN and the
		// INSERT can land on different connections.
		const slow = createDb(process.env.TEST_DATABASE_URL!);

		try {
			await slow.db.transaction(async (tx) => {
				// Takes the lower seq, holds it uncommitted for the callback's life.
				await tx.execute(sql`
					INSERT INTO audit_event (actor_type, action) VALUES ('system', ${`${marker}.slow`})
				`);

				// Commits with a higher seq while the first is still open.
				await recordEvent(db, {
					action: `${marker}.fast`,
					actor: { type: 'system', id: null }
				});

				const first = await readActivity(db, { cursor: null, action: marker });
				// The uncommitted row is invisible, and the committed one sorts above
				// the horizon, so neither is delivered yet.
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
		// The case a `seq` keyset gets wrong for good (SEQ-ORDER-GAPS' shape, and
		// fan-out's second failure mode). `first` belongs to the oldest
		// transaction but takes the higher seq; `second` commits first with the
		// lower seq while a third transaction holds the horizon between them. The
		// page in that moment delivers `first` and must not deliver `second`, and
		// the next page, from that page's cursor, must.
		const marker = `late-${crypto.randomUUID()}`;
		const url = process.env.TEST_DATABASE_URL!;
		const older = createDb(url);
		const holder = createDb(url);

		let release!: () => void;
		const released = new Promise<void>((resolve) => (release = resolve));
		let holding: Promise<void> | undefined;

		try {
			await older.db.transaction(async (tx) => {
				// An id now, so this transaction is the oldest of the three.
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
			// The premise: the late row really does have the lower seq.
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
		// The keyset's transaction id is stored at insert. `xmin` moved with every
		// UPDATE, so an erasure clearing `ip` put the row back in front of every
		// consumer's cursor; nothing the erasure changes is published.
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

	// F-22: every cursor the server issues names the last event of a page, so a
	// current, well-formed one naming no event was made up by the caller.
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
			// Before the first event, as the legacy cursor `1:0` names it.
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
		// `seq` is projected as text, and an unqualified `ORDER BY … seq` sorts
		// by the output column: '1000' before '990'. The cursor compares the
		// bigint, so a page boundary inside the run left 990…999 behind it for
		// good. One transaction, so one xmin and the order falls through to seq.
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
		// The driver parses jsonb numerics into IEEE doubles, so reading `meta` as
		// an object loses the value before it is ever serialised (spec §4.1). Read
		// as text and spliced, the digits survive end to end.
		const action = `precision-${crypto.randomUUID()}`;
		await db.execute(sql`
			INSERT INTO audit_event (actor_type, action, meta)
			VALUES ('system', ${action}, ${'{"amount":1234567890123456789,"d":0.1234567890123456789}'}::jsonb)
		`);

		await awaitHorizon(db);
		const body = serializeActivityPage(await readActivity(db, { cursor: null, action }));

		expect(body).toContain('1234567890123456789');
		expect(body).toContain('0.1234567890123456789');
		// What JSON.parse would have produced, and must not appear.
		expect(body).not.toContain('1234567890123456800');
		// Still valid JSON, with meta an object rather than a quoted string.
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

// The keyset's transaction ids. Only the trigger on `audit_event` writes them,
// and nothing may change one afterwards: an id chosen by a caller, or moved
// later, could put an event below a consumer's cursor, where it is never read.
describe('audit_event_xid', () => {
	it('records the inserting transaction, the same id as xmin', async () => {
		// The same number a cursor keyed on `xmin` carried, which is what lets
		// one issued before this table existed resume where it left off.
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

// `action` reaches a LIKE, and `_` and `%` are that operator's metacharacters.
// Unescaped, the prefix match spec §7.1 documents becomes a pattern the caller
// can widen — and a consumer cannot tell that the extra rows are not its own
// filter's answer. Action names in this codebase contain `_` (`api_token.created`).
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

		// A substring match, had the `%` reached LIKE unescaped. Escaped, the
		// honest answer is nothing: no action begins with a literal `%`.
		await awaitHorizon(db);
		const page = await readActivity(db, { cursor: null, action: `%${marker}` });

		expect(page.events).toEqual([]);
	});
});
