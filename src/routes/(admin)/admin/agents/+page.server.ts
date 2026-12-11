import { error, fail } from '@sveltejs/kit';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { pendingAction } from '#lib/server/db/schema/index.ts';
import {
	grantOwner,
	listBlockedIssuerGrants,
	listGrants,
	mayReallow,
	reallowGrant,
	revokeGrant
} from '#lib/server/oauth/grants.ts';
import { OpError } from '#lib/server/ops/errors.ts';
import {
	confirmPendingAction,
	listPendingActions,
	rejectPendingAction
} from '#lib/server/ops/pending.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * A person's agents and what they are waiting on (operations spec §Identity
 * and OAuth, Console). Each person sees their own; an admin sees everyone's
 * and may end any of them. These are console decisions about agents, not
 * operations exposed to them: an agent cannot confirm its own request.
 */
export const load: PageServerLoad = async ({ locals }) => {
	const db = getDb();
	const scope = locals.staff!.role === 'admin' ? {} : { staffId: locals.staff!.id };
	const [grants, blocked, pending] = await Promise.all([
		listGrants(db, scope),
		listBlockedIssuerGrants(db, scope),
		listPendingActions(db, scope)
	]);
	const bodies = await proposedBodies(
		db,
		pending.filter((action) => action.operation === 'agreements.set_body').map(({ id }) => id)
	);
	// Every block is listed, liftable or not, so the person knows why Claude
	// cannot connect; one they may not lift says who can instead of a button.
	return {
		grants,
		blocked: blocked.map(({ revokedByStaffId, ...row }) => ({
			...row,
			reallowable: mayReallow({ revokedByStaffId }, locals.staff!)
		})),
		pending: pending.map((action) => ({ ...action, bodies: bodies.get(action.id) ?? null })),
		isAdmin: locals.staff!.role === 'admin'
	};
};

const storedBodies = z.object({ bodies: z.record(z.string(), z.string()) });

/**
 * The text a pending `agreements.set_body` would write, per locale, as it
 * would write it: trimmed, an empty locale left out, in the enabled order.
 * Its description names only the version, and what the person confirms is
 * what requesters sign, so the page shows the text itself. It is the agent's,
 * so the page prints it as text and never renders it.
 */
async function proposedBodies(db: ReturnType<typeof getDb>, ids: string[]) {
	const result = new Map<string, { locale: string; body: string }[]>();
	if (ids.length === 0) return result;
	const rows = await db
		.select({ id: pendingAction.id, input: pendingAction.input })
		.from(pendingAction)
		.where(inArray(pendingAction.id, ids));
	for (const row of rows) {
		const parsed = storedBodies.safeParse(row.input);
		if (!parsed.success) continue;
		result.set(
			row.id,
			getConfig()
				.locales.map((locale) => ({ locale, body: (parsed.data.bodies[locale] ?? '').trim() }))
				.filter((entry) => entry.body.length > 0)
		);
	}
	return result;
}

const id = z.string().uuid();

/** A refusal from the pending-action functions, as the page can say it. */
function decisionFailure(cause: unknown) {
	if (!(cause instanceof OpError)) throw cause;
	if (cause.code === 'forbidden') error(403, 'Forbidden');
	if (cause.code === 'not_found') error(404, 'Not found');
	return fail(409, { message: cause.code });
}

export const actions: Actions = {
	revoke: async ({ request, locals }) => {
		const grantId = id.safeParse((await request.formData()).get('grantId'));
		if (!grantId.success) error(404, 'Not found');
		const db = getDb();
		const grant = await grantOwner(db, grantId.data);
		if (!grant) error(404, 'Not found');
		if (grant.staffUserId !== locals.staff!.id && locals.staff!.role !== 'admin') {
			error(403, 'Forbidden');
		}
		await revokeGrant(db, { grantId: grantId.data, byStaffId: locals.staff!.id });
		return { saved: true };
	},

	// An admin any block; the owner only one they made themselves on this
	// page (`mayReallow`). A revocation by an admin, by SCIM or by a refused
	// sign-in is not the person's to overrule. `reallowGrant` holds the same
	// rule in its own condition.
	reallow: async ({ request, locals }) => {
		const grantId = id.safeParse((await request.formData()).get('grantId'));
		if (!grantId.success) error(404, 'Not found');
		const db = getDb();
		const grant = await grantOwner(db, grantId.data);
		if (!grant) error(404, 'Not found');
		if (grant.staffUserId !== locals.staff!.id && locals.staff!.role !== 'admin') {
			error(403, 'Forbidden');
		}
		if (!mayReallow(grant, locals.staff!)) error(403, 'Forbidden');
		await reallowGrant(db, {
			grantId: grantId.data,
			byStaffId: locals.staff!.id,
			role: locals.staff!.role
		});
		return { saved: true };
	},

	confirm: async ({ request, locals }) => {
		const pendingId = id.safeParse((await request.formData()).get('pendingId'));
		if (!pendingId.success) error(404, 'Not found');
		try {
			const result = await confirmPendingAction(getDb(), {
				id: pendingId.data,
				staffId: locals.staff!.id,
				via: 'console'
			});
			// It ran and refused (a stale version, a taken slug): recorded as
			// failed, and the person is told why rather than shown a success.
			if (result.outcome === 'failed') {
				return fail(409, { message: result.error?.code ?? 'failed', pendingId: pendingId.data });
			}
		} catch (cause) {
			return decisionFailure(cause);
		}
		return { saved: true };
	},

	reject: async ({ request, locals }) => {
		const pendingId = id.safeParse((await request.formData()).get('pendingId'));
		if (!pendingId.success) error(404, 'Not found');
		try {
			await rejectPendingAction(getDb(), { id: pendingId.data, staffId: locals.staff!.id });
		} catch (cause) {
			return decisionFailure(cause);
		}
		return { saved: true };
	}
};
