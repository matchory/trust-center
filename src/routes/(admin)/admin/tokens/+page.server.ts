import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { API_CAPABILITIES } from '#lib/api-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { createToken, listTokens, revokeToken } from '#lib/server/api/tokens.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { requireAdmin } from './guard';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	return { tokens: await listTokens(getDb()) };
};

const tokenId = z.string().uuid();

const mintSchema = z.object({
	name: z.string().trim().min(1).max(100),
	// `.min(1)` and not `.default([])`: a token with no capability can do
	// nothing, and the CHECK on api_token would reject it anyway — better a
	// field error than a 500 from the database.
	capabilities: z.array(z.enum(API_CAPABILITIES)).min(1),
	// End of the chosen day, not its start. `<input type="date">` submits
	// `YYYY-MM-DD`, and `new Date('2026-12-31')` is midnight UTC — so a token
	// given an expiry of today would be rejected by `resolveToken` the moment it
	// was minted, and one given tomorrow would die overnight. `expires_at` is
	// compared against `now()`, which is what makes this different from the
	// other date fields in the admin area; /admin/audit's `day(value, true)`
	// takes the same end-of-day reading for the same reason.
	expiresAt: z
		.string()
		.trim()
		.transform((value) => (value ? new Date(`${value}T23:59:59.999Z`) : null))
		.refine((value) => value === null || !Number.isNaN(value.getTime()), 'invalid date'),
	labelIds: z.array(z.string().uuid()).default([])
});

export const actions: Actions = {
	/**
	 * Minting lives on the **list** route, not on the form's own (spec §9.7).
	 * A8 puts the reveal on the list, and the secret exists in exactly one
	 * place: this action's response body. Posting here is what puts it there —
	 * the alternative is a redirect carrying it in a URL, or a flash cookie, and
	 * both write the one credential the caller is supposed to hold to somewhere
	 * it can be read again.
	 *
	 * Dismissing the reveal is therefore a plain navigation to this route's
	 * clean URL. **No new state anywhere**, which is the property that matters.
	 *
	 * The form that reaches this action carries **no `use:enhance`**, and that is
	 * load-bearing twice over. Kit's fallback applies an action result only when
	 * `location.pathname === action.pathname` ("otherwise `form` will be updated
	 * erroneously", `app/forms.js`), so an enhanced cross-route post would drop
	 * this token on the floor without a word. And the reveal's dismissal *is*
	 * the URL: the browser sits on `?/mint` after the post, so "I have stored it"
	 * is a real navigation to the clean path. Enhance it and the URL is already
	 * clean, and that link stops doing anything.
	 */
	mint: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await request.formData();
		const parsed = mintSchema.safeParse({
			name: form.get('name'),
			// One repeated `capabilities` field per checked box, as the tier
			// checkboxes on /admin/rules do it.
			capabilities: form.getAll('capabilities').map(String),
			expiresAt: form.get('expiresAt') ?? '',
			labelIds: form.getAll('labelIds').map(String)
		});

		// A refusal goes back to the form, not to this page. Without enhance a
		// `fail()` would render the *list* — the operator would be looking at a
		// token table being told a field is required, with no field in sight. The
		// field name rides in the query because that is all there is to carry: a
		// rejected mint produced no token and no row, so there is nothing to
		// persist and nothing secret to leak.
		if (!parsed.success) {
			const field = String(parsed.error.issues[0]?.path[0] ?? 'name');
			redirect(
				303,
				`${localizePath('/admin/tokens/new', locals.locale)}?error=${encodeURIComponent(field)}`
			);
		}

		// `createToken` records the audit event itself, with the name and
		// capabilities but never the credential (spec §7.2).
		const { token } = await createToken(getDb(), { ...parsed.data, staffId: staff.id });

		// Returned to the page, never persisted and never logged: this is the one
		// moment the credential exists outside the caller's hands (spec §3.2).
		return { token };
	},

	revoke: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await request.formData();
		const parsed = tokenId.safeParse(form.get('id'));
		// Validated rather than passed through: an id that is not a uuid reaches
		// Postgres as a cast error and 500s a page that should have said no.
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'id' });

		// `revokeToken` records the audit event itself, and only for a call that
		// actually transitioned a row — so nothing is recorded here.
		await revokeToken(getDb(), { id: parsed.data, staffId: staff.id });

		return { revoked: true };
	}
};
