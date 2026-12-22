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
		auditSinkStatus(getDb())
	]);

	return {
		endpoints,
		auditSink,
		formats: EGRESS_FORMATS,
		egressEnabled: getConfig().egress.enabled,
		creating: url.searchParams.has('new')
	};
};

const SKIPPED_SHOWN = 50;

export const actions: Actions = {
	// An action, not part of the load: the check reads the whole log.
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
					format: String(form.get('format') ?? ''),
					patterns: parsePatterns(form.get('patterns'))
				},
				{ staffUserId: staff.id, ip: clientIp(event) }
			);
		} catch (cause) {
			if (cause instanceof EndpointInvalid) {
				return fail<AdminActionFailure>(400, { field: cause.field, values: typedValues(form) });
			}
			throw cause;
		}

		redirect(303, localizePath('/admin/settings/integrations', event.locals.locale));
	}
};
