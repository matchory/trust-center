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
 * The audit sink must keep what egress withholds: it is the operator's verbatim record, and its
 * digest chain would not reveal a redaction.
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

		// `staff.login.denied` has no enricher, so its `meta` goes out verbatim.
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

	it('withholds the sign-in name of an unmatched SCIM deactivation from an endpoint', async () => {
		const marker = `egress-unmatched-${crypto.randomUUID()}`;
		await recordEvent(db, {
			action: 'scim_user.deactivation_unmatched',
			actor: { type: 'system', id: null },
			subjectId: marker,
			meta: { userName: `${marker}@partner.example` }
		});
		const [row] = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, marker));

		const outcome = await enrichEvent(db, row!, CONTEXT);
		expect(outcome).toMatchObject({ kind: 'model', model: { data: {} } });
		expect(JSON.stringify(outcome)).not.toContain('@partner.example');
	});

	it('withholds nothing from an action that declares no withheld key', async () => {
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
			SELECT ${sql.raw(AUDIT_SELECT)} FROM audit_event e WHERE subject_id = ${marker}
		`)) as unknown as AuditRowText[];

		const body = new TextDecoder().decode(serializeBatch(rows).body);

		expect(body).toContain(`sub-${marker}`);
		expect(body).toContain(`refused-${marker}@partner.example`);
		expect(body).toContain(`grp-${marker}`);
		expect(WITHHELD_META_KEYS['staff.login.denied']).toContain('email');
	});
});
