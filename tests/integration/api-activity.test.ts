import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import {
	decodeCursor,
	readActivity,
	serializeActivityPage
} from '../../src/lib/server/api/activity';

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

		const page = await readActivity(db, { cursor: null, action: 'document.downloaded' });
		const serialised = JSON.stringify(page);

		expect(serialised).not.toContain('198.51.100.7');
		expect(serialised).not.toContain('Mozilla');
		expect(serialised).not.toContain('req-personal');
		// The actor's *type* is exposed; its id is not (spec §7.2).
		expect(page.events.some((event) => event.actorType === 'requester')).toBe(true);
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

			const second = await readActivity(db, { cursor: null, action: marker });
			expect(second.events.map((event) => event.action).sort()).toEqual([
				`${marker}.fast`,
				`${marker}.slow`
			]);
		} finally {
			await slow.close();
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

	it('publishes a high-precision jsonb number without corrupting it', async () => {
		// The driver parses jsonb numerics into IEEE doubles, so reading `meta` as
		// an object loses the value before it is ever serialised (spec §4.1). Read
		// as text and spliced, the digits survive end to end.
		const action = `precision-${crypto.randomUUID()}`;
		await db.execute(sql`
			INSERT INTO audit_event (actor_type, action, meta)
			VALUES ('system', ${action}, ${'{"amount":1234567890123456789,"d":0.1234567890123456789}'}::jsonb)
		`);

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
		const page = await readActivity(db, { cursor: null, limit: 100_000 });
		expect(page.events.length).toBeLessThanOrEqual(500);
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
		const page = await readActivity(db, { cursor: null, action: `%${marker}` });

		expect(page.events).toEqual([]);
	});
});
