import { error, fail } from '@sveltejs/kit';
import { inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import type { Db } from '#lib/server/db/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { agentResourceUrl } from '#lib/server/http/agent-auth.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { surfaceOpen } from '#lib/server/http/agent-surface.ts';
import { pendingAction } from '#lib/server/db/schema/index.ts';
import {
	grantOwner,
	listBlockedGrants,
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
import { REVIEW_TYPES, reviewedTypes, setReviewedTypes } from '#lib/server/ops/review.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	// The hook lets a signed-in read through while agents are off, so this page must refuse itself.
	const config = getConfig();
	if (!surfaceOpen('either', config)) error(404, 'Agents are not enabled on this deployment.');
	const db = getDb();
	const scope = locals.staff!.role === 'admin' ? {} : { staffId: locals.staff!.id };
	const isAdmin = locals.staff!.role === 'admin';
	const [grants, blocked, pending, reviewed] = await Promise.all([
		listGrants(db, scope),
		listBlockedGrants(db, scope),
		listPendingActions(db, { ...scope, locale: locals.locale }),
		isAdmin ? reviewedTypes(db) : null
	]);
	const proposed = await proposedText(
		db,
		pending.map(({ id }) => id)
	);
	return {
		grants,
		blocked: blocked.map(({ revokedByStaffId, ...row }) => ({
			...row,
			reallowable: mayReallow({ revokedByStaffId }, locals.staff!)
		})),
		pending: pending.map((action) => ({
			...action,
			bodies: proposed.get(action.id)?.bodies ?? null,
			translations: proposed.get(action.id)?.translations ?? null
		})),
		isAdmin,
		mcpUrl: surfaceOpen('mcp', config) ? agentResourceUrl('mcp') : null,
		review: reviewed && { types: REVIEW_TYPES, reviewed }
	};
};

const storedBodies = z.record(z.string(), z.string());
const storedTranslations = z.record(z.string(), z.record(z.string(), z.string()));

async function proposedText(db: Db, ids: string[]) {
	const result = new Map<
		string,
		{
			bodies?: { locale: string; body: string }[];
			translations?: { locale: string; field: string; text: string }[];
		}
	>();
	if (ids.length === 0) return result;
	// The two keys alone: an upload's input holds its whole file.
	const rows = await db
		.select({
			id: pendingAction.id,
			bodies: sql<unknown>`${pendingAction.input}->'bodies'`,
			translations: sql<unknown>`${pendingAction.input}->'translations'`
		})
		.from(pendingAction)
		.where(inArray(pendingAction.id, ids));
	const { locales } = getConfig();
	for (const row of rows) {
		const bodies = storedBodies.safeParse(row.bodies);
		const translations = storedTranslations.safeParse(row.translations);
		result.set(row.id, {
			...(bodies.success && {
				bodies: locales
					.map((locale) => ({ locale, body: (bodies.data[locale] ?? '').trim() }))
					.filter((entry) => entry.body.length > 0)
			}),
			...(translations.success && {
				translations: locales.flatMap((locale) =>
					Object.entries(translations.data[locale] ?? {})
						.map(([field, text]) => ({ locale, field, text: text.trim() }))
						.filter((entry) => entry.text.length > 0)
				)
			})
		});
	}
	return result;
}

const id = z.string().uuid();

function decisionFailure(cause: unknown) {
	if (!(cause instanceof OpError)) throw cause;
	if (cause.code === 'forbidden') error(403, 'Forbidden');
	if (cause.code === 'not_found') error(404, 'Not found');
	return fail(409, { message: cause.code });
}

async function grantForDecision(request: Request, locals: App.Locals) {
	const grantId = id.safeParse((await readForm(request)).get('grantId'));
	if (!grantId.success) error(404, 'Not found');
	const db = getDb();
	const grant = await grantOwner(db, grantId.data);
	if (!grant) error(404, 'Not found');
	if (grant.staffUserId !== locals.staff!.id && locals.staff!.role !== 'admin') {
		error(403, 'Forbidden');
	}
	return { db, grantId: grantId.data, grant };
}

export const actions: Actions = {
	revoke: async ({ request, locals }) => {
		const { db, grantId } = await grantForDecision(request, locals);
		await revokeGrant(db, { grantId, byStaffId: locals.staff!.id });
		return { saved: true };
	},

	reallow: async ({ request, locals }) => {
		const { db, grantId, grant } = await grantForDecision(request, locals);
		if (!mayReallow(grant, locals.staff!)) error(403, 'Forbidden');
		await reallowGrant(db, {
			grantId,
			byStaffId: locals.staff!.id,
			role: locals.staff!.role
		});
		return { saved: true };
	},

	confirm: async ({ request, locals }) => {
		const pendingId = id.safeParse((await readForm(request)).get('pendingId'));
		if (!pendingId.success) error(404, 'Not found');
		try {
			const result = await confirmPendingAction(getDb(), {
				id: pendingId.data,
				staffId: locals.staff!.id,
				via: 'console'
			});
			if (result.outcome === 'failed') {
				const { error: cause } = result;
				return fail(409, {
					message: cause?.reason === 'outdated' ? cause.reason : (cause?.code ?? 'failed'),
					pendingId: pendingId.data
				});
			}
		} catch (cause) {
			return decisionFailure(cause);
		}
		return { saved: true };
	},

	review: async (event) => {
		if (event.locals.staff!.role !== 'admin') error(403, 'Forbidden');
		const parsed = z
			.array(z.enum(REVIEW_TYPES))
			.safeParse((await readForm(event.request)).getAll('review'));
		if (!parsed.success) return fail(400, { message: 'invalid' });
		const db = getDb();
		await db.transaction(async (raw) => {
			const tx = raw as unknown as Db;
			const before = await reviewedTypes(tx);
			await setReviewedTypes(tx, parsed.data);
			const after = await reviewedTypes(tx);
			if (before.join() === after.join()) return;
			await recordEvent(tx, {
				action: 'settings.agents.review_set',
				actor: { type: 'staff', id: event.locals.staff!.id },
				subjectType: 'setting',
				subjectId: 'agents',
				ip: clientIp(event) ?? undefined,
				meta: { review: after }
			});
		});
		return { reviewSaved: true };
	},

	reject: async ({ request, locals }) => {
		const pendingId = id.safeParse((await readForm(request)).get('pendingId'));
		if (!pendingId.success) error(404, 'Not found');
		try {
			await rejectPendingAction(getDb(), { id: pendingId.data, staffId: locals.staff!.id });
		} catch (cause) {
			return decisionFailure(cause);
		}
		return { saved: true };
	}
};
