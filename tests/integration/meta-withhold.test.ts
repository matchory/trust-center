import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import { WITHHELD_META_KEYS } from '../../src/lib/server/audit/meta-keys';
import {
	AUDIT_SELECT,
	serializeBatch,
	type AuditRowText
} from '../../src/lib/server/auditsink/serialize';
import { auditEvent } from '../../src/lib/server/db/schema';
import { enrichEvent } from '../../src/lib/server/egress/enrich';

/**
 * The boundary `WITHHELD_META_KEYS` draws, proved on both sides of it.
 *
 * `tests/integration/api-activity.test.ts` proves the `activity:read` half. This
 * file proves the other two readers of `audit_event.meta`: event egress, which
 * publishes to an operator-configured endpoint that may be a third party's chat
 * or automation service, and the audit sink, which is the operator's own
 * verbatim compliance record and must therefore keep everything.
 *
 * The second assertion is as load-bearing as the first. A later reader who finds
 * a withhold list and applies it "for consistency" to the sink turns an
 * attested ledger into a redacted one, and the digest chain would not notice
 * because it covers whatever bytes were shipped.
 */

let db: Db;
let close: () => Promise<void>;

const CONTEXT = { baseUrl: 'https://trust.example.com', locale: 'en' };

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// Nothing to clean: `audit_event` forbids DELETE (drizzle/0003) and this file
	// writes nothing else.
	await close();
});

async function recordDenial(marker: string): Promise<typeof auditEvent.$inferSelect> {
	await recordEvent(db, {
		action: 'staff.login.denied',
		actor: { type: 'staff-unresolved', id: null },
		subjectId: marker,
		meta: {
			oidcSub: `sub-${marker}`,
			email: `refused-${marker}@partner.example`,
			groups: [`grp-${marker}`],
			reason: 'no_role'
		}
	});

	const [row] = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, marker)).limit(1);
	if (!row) throw new Error(`no audit row for ${marker}`);
	return row;
}

describe('event egress', () => {
	it('withholds the IdP claims a refused login recorded', async () => {
		const marker = `egress-denied-${crypto.randomUUID()}`;
		const row = await recordDenial(marker);

		// `staff.login.denied` has no enricher, so this is the fallback path — the
		// one that carries `meta` verbatim into `data`. An operator subscribing an
		// endpoint to `staff.*` is a valid filter (`isValidPattern`) and `fanOut`
		// has no action allow-list, so this event really can reach a webhook.
		const outcome = await enrichEvent(db, row, CONTEXT);
		expect(outcome.kind).toBe('model');
		if (outcome.kind !== 'model') return;

		const payload = JSON.stringify(outcome.model);
		expect(payload).not.toContain(`sub-${marker}`);
		expect(payload).not.toContain(`refused-${marker}@partner.example`);
		expect(payload).not.toContain(`grp-${marker}`);

		expect(Object.keys(outcome.model.data).sort()).toEqual(['reason']);
		expect(outcome.model.data.reason).toBe('no_role');
	});

	it('withholds nothing from an action that declares no withheld key', async () => {
		// The withhold is per action name, like the declaration it sits beside: an
		// action nobody has withheld anything for must pass through untouched, or
		// this becomes a filter that quietly narrows every payload.
		const marker = `egress-plain-${crypto.randomUUID()}`;
		await recordEvent(db, {
			action: 'label.created',
			actor: { type: 'staff', id: crypto.randomUUID() },
			subjectId: marker,
			meta: { key: 'strategic-customer' }
		});

		const [row] = await db
			.select()
			.from(auditEvent)
			.where(eq(auditEvent.subjectId, marker))
			.limit(1);
		const outcome = await enrichEvent(db, row!, CONTEXT);

		expect(outcome.kind === 'model' && outcome.model.data).toEqual({ key: 'strategic-customer' });
	});
});

describe('the audit sink', () => {
	it('ships a withheld key verbatim — it is the ledger, not a consumer', async () => {
		const marker = `sink-denied-${crypto.randomUUID()}`;
		await recordDenial(marker);

		const rows = (await db.execute(sql`
			SELECT ${sql.raw(AUDIT_SELECT)} FROM audit_event WHERE subject_id = ${marker}
		`)) as unknown as AuditRowText[];

		const body = new TextDecoder().decode(serializeBatch(rows).body);

		// The operator's own compliance record, going to the operator's own
		// bucket. An incident responder reading it after the staff_user row is
		// gone has nothing else to identify the refused identity with.
		expect(body).toContain(`sub-${marker}`);
		expect(body).toContain(`refused-${marker}@partner.example`);
		expect(body).toContain(`grp-${marker}`);
		// Stated so the intent survives a refactor of the list: the sink is
		// deliberately outside it.
		expect(WITHHELD_META_KEYS['staff.login.denied']).toContain('email');
	});
});
