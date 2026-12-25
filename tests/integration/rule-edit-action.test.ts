import { randomUUID } from 'node:crypto';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbModules } from '../helpers/ops';
import { fakeRequestEvent } from '../helpers/request-event';
import { useTestConfig } from '../helpers/config';
import { seedStaff } from '../setup/fixtures';
import type { RuleInput } from '../../src/lib/server/access/rules';

const domain = `rule-edit-${randomUUID().slice(0, 8)}.example`;
const STALE = { status: 409, data: { field: 'expectedVersion', message: 'stale' } };

let staffId: string;

beforeAll(async () => {
	useTestConfig();
	staffId = await seedStaff((await dbModules()).db);
});

afterAll(async () => {
	const { db, schema } = await dbModules();
	await db.delete(schema.accessRule).where(like(schema.accessRule.pattern, `%${domain}`));
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const page = () => import('../../src/routes/(admin)/admin/rules/[id=uuid]/+page.server');

async function newRule(input: Partial<RuleInput> = {}): Promise<string> {
	const { createRule } = await import('../../src/lib/server/access/rules');
	return createRule(
		(await dbModules()).db,
		{
			pattern: `${randomUUID().slice(0, 8)}.${domain}`,
			action: 'auto_approve',
			tiers: ['request'],
			priority: 100,
			requiredLabelId: null,
			note: 'first line\nsecond line',
			...input
		},
		{ staffId }
	);
}

/** The form a browser holds from the moment it opened the rule. */
async function openRule(id: string) {
	const { load, actions } = await page();
	const { rule } = (await load(fakeRequestEvent({ params: { id } }) as never)) as {
		rule: RuleInput & { version: string };
	};
	const post = (action: 'saveMeta' | 'remove', form: FormData) => {
		const event = fakeRequestEvent({
			params: { id },
			locals: { staff: { id: staffId }, locale: 'de' } as never
		});
		const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
		return (actions[action] as (event: unknown) => Promise<unknown>)({ ...event, request });
	};

	return {
		save(change: Partial<RuleInput> = {}) {
			const values = { ...rule, ...change };
			const form = new FormData();
			form.set('expectedVersion', String(rule.version));
			form.set('pattern', values.pattern);
			form.set('action', values.action);
			for (const tier of values.tiers) form.append('tiers', tier);
			form.set('priority', String(values.priority));
			form.set('requiredLabelId', values.requiredLabelId ?? '');
			form.set('note', values.note ?? '');
			return post('saveMeta', form);
		},
		remove() {
			const form = new FormData();
			form.set('expectedVersion', String(rule.version));
			return post('remove', form);
		},
		post
	};
}

async function stored(id: string) {
	const { getRule } = await import('../../src/lib/server/access/rules');
	return getRule((await dbModules()).db, id);
}

async function events(id: string, action: string) {
	const { db, schema } = await dbModules();
	return db
		.select({ id: schema.auditEvent.id })
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.subjectId, id), eq(schema.auditEvent.action, action)));
}

describe('saving a rule', () => {
	for (const [what, change] of [
		['the action', { action: 'deny', tiers: [] }],
		['only the tiers', { tiers: ['nda', 'request'] }],
		['only the note', { note: 'another note' }]
	] as const) {
		it(`is refused when somebody else changed ${what} since the page was opened`, async () => {
			const id = await newRule();
			const [mine, theirs] = [await openRule(id), await openRule(id)];

			expect(await theirs.save(change as Partial<RuleInput>)).toEqual({ saved: true });
			expect(await mine.save({ priority: 5 })).toMatchObject(STALE);

			expect(await stored(id)).toMatchObject({ priority: 100, ...change });
			expect(await events(id, 'access_rule.updated')).toHaveLength(1);
		});
	}

	it('goes through again and again when nobody else did', async () => {
		const id = await newRule();
		expect(await (await openRule(id)).save({ priority: 5 })).toEqual({ saved: true });
		expect(await (await openRule(id)).save({ action: 'deny', tiers: [] })).toEqual({ saved: true });
		expect(await stored(id)).toMatchObject({ priority: 5, action: 'deny', tiers: [] });
	});

	it('records nothing when nothing changed', async () => {
		const id = await newRule();
		expect(await (await openRule(id)).save()).toEqual({ saved: true });
		expect(await events(id, 'access_rule.updated')).toHaveLength(0);
	});

	it('is refused without a version', async () => {
		const id = await newRule();
		const form = new FormData();
		form.set('pattern', `other.${domain}`);
		form.set('action', 'review');
		expect(await (await openRule(id)).post('saveMeta', form)).toMatchObject(STALE);
	});

	it('lets one of two simultaneous saves through', async () => {
		const id = await newRule();
		const [mine, theirs] = [await openRule(id), await openRule(id)];
		const results = await Promise.all([mine.save({ priority: 5 }), theirs.save({ priority: 6 })]);

		expect(results).toContainEqual({ saved: true });
		expect(results).toContainEqual(expect.objectContaining(STALE));
		expect(await events(id, 'access_rule.updated')).toHaveLength(1);
	});
});

describe('deleting a rule', () => {
	it('is refused when the rule changed since the page was opened', async () => {
		const id = await newRule();
		const mine = await openRule(id);
		await (await openRule(id)).save({ action: 'deny', tiers: [] });

		expect(await mine.remove()).toMatchObject(STALE);
		expect(await stored(id)).toMatchObject({ action: 'deny' });
		expect(await events(id, 'access_rule.deleted')).toHaveLength(0);
	});

	it('deletes the rule the page showed', async () => {
		const id = await newRule();
		await expect((await openRule(id)).remove()).rejects.toMatchObject({ status: 303 });
		expect(await stored(id)).toBeNull();
	});
});
