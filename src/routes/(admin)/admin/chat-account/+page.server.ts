import { error, fail } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { createLinkCode, listAccounts, unlinkAccount } from '#lib/server/chat/accounts.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { decidingChannels } from '#lib/server/egress/endpoints.ts';
import { requestOrigin } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

const available = () => getConfig().egress.enabled && decidingChannels().length > 0;

export const load: PageServerLoad = async ({ locals }) => ({
	accounts: await listAccounts(getDb(), locals.staff!.id),
	available: available()
});

export const actions: Actions = {
	code: async ({ locals }) => {
		if (!available()) error(404);
		return { link: await createLinkCode(getDb(), locals.staff!.id) };
	},

	unlink: async (event) => {
		const parsed = z
			.string()
			.uuid()
			.safeParse((await readForm(event.request)).get('id'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		const unlinked = await unlinkAccount(getDb(), {
			id: parsed.data,
			staffId: event.locals.staff!.id,
			origin: requestOrigin(event)
		});
		if (!unlinked) error(404);
		return { unlinked: true };
	}
};
