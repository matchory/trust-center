import { type AdminActionFailure, typedValues } from '#lib/server/admin/actions.ts';
import { fail, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { findSkippedEvents } from '#lib/server/auditsink/gaps.ts';
import { auditSinkStatus } from '#lib/server/auditsink/status.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { EGRESS_FORMATS } from '#lib/server/db/schema/index.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { createEndpoint, EndpointInvalid, listEndpoints } from '#lib/server/egress/endpoints.ts';
import { requireAdmin } from './guard';
import { parsePatterns } from './patterns';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	requireAdmin(locals);

	const [endpoints, auditSink] = await Promise.all([
		listEndpoints(getDb()),
		// Read-only, and on the same page rather than its own route: a status
		// panel with no write path does not warrant one (spec §10).
		auditSinkStatus(getDb())
	]);

	return {
		endpoints,
		auditSink,
		// The same list the edit page renders, so the create form's options come
		// from the enum rather than being spelled out in markup — a format added
		// to the enum but not to the dropdown is one nothing can select.
		formats: EGRESS_FORMATS,
		// So the page can say why nothing is being delivered — a configured
		// endpoint that delivers nothing otherwise looks like a bug.
		egressEnabled: getConfig().egress.enabled,
		// The create form opens on "New" (`?new`), a link rather than a script,
		// so it opens without JavaScript too.
		creating: url.searchParams.has('new')
	};
};

/** As many as the panel lists; the count says how many there are in all. */
const SKIPPED_SHOWN = 50;

export const actions: Actions = {
	/**
	 * Reads only. A button rather than a line rendered on every visit, because
	 * the check joins on `xmin` and so reads the whole log (`gaps.ts`).
	 */
	checkGaps: async ({ locals }) => {
		requireAdmin(locals);
		const skipped = await findSkippedEvents(getDb());

		return {
			gapCheck: {
				count: skipped.length,
				events: skipped
					.slice(0, SKIPPED_SHOWN)
					.map((event) => ({ seq: event.seq, at: event.at, action: event.action }))
			}
		};
	},
	create: async (event) => {
		const staff = requireAdmin(event.locals);
		const form = await readForm(event.request);

		try {
			await createEndpoint(
				getDb(),
				{
					name: String(form.get('name') ?? ''),
					url: String(form.get('url') ?? ''),
					// Not narrowed here: `validate()` owns the format rule and already
					// throws `EndpointInvalid(…, 'format')`, which the catch below turns
					// into exactly the `fail` a route-level check would have returned.
					format: String(form.get('format') ?? ''),
					patterns: parsePatterns(form.get('patterns'))
				},
				{ staffUserId: staff.id, ip: clientIp(event) }
			);
		} catch (cause) {
			// A URL the destination rules refuse, or a malformed pattern, is an
			// operator typo — the same `fail(400, { field })` shape
			// /admin/settings/access uses, not a 500.
			if (cause instanceof EndpointInvalid) {
				return fail<AdminActionFailure>(400, { field: cause.field, values: typedValues(form) });
			}
			throw cause;
		}

		// The list without `?new`: the form closes and the new endpoint is in it.
		redirect(303, localizePath('/admin/settings/integrations', event.locals.locale));
	}
};
