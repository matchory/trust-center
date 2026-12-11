import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { defaultGrantDays } from '#lib/server/access/grants.ts';
import { listGroups } from '#lib/server/access/groups.ts';
import {
	MAX_BULK_INVITES,
	MAX_INVITES_PER_HOUR,
	parseInviteAddresses
} from '#lib/admin/invite-addresses.ts';
import {
	InviteDeniedByRule,
	inviteRequester,
	inviteRequesters,
	InviteRejected,
	requestableDocuments
} from '#lib/server/access/requests.ts';
import { PHASE_TIERS } from '#lib/server/access/scope.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { DefaultTemplateMissing, RequirementNotRenderable } from '#lib/server/nda/requirements.ts';
import { acceptanceDueDays, acceptanceScope, defaultTemplateId } from '#lib/server/nda/settings.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * The invitation surface lives under `/admin/grants` rather than beside the
 * request queue, because what it produces *is* a grant: an operator looking for
 * "give this person access without waiting to be asked" looks at the list of
 * who holds access. `/admin/requests` is the queue of what prospects asked for,
 * and an invitation is never in it — no `access_request` row is written at all.
 */
export const load: PageServerLoad = async ({ locals }) => {
	const db = getDb();
	const config = getConfig();

	const [documents, groups, defaultTermDays, defaultTemplate] = await Promise.all([
		requestableDocuments(db, locals.locale),
		listGroups(db),
		defaultGrantDays(db, config.accessGrantDefaultDays),
		defaultTemplateId(db)
	]);

	return {
		documents,
		groups,
		tiers: [...PHASE_TIERS],
		defaultTermDays,
		// §4.4 fails closed, so an `nda`-tier scope with no default agreement
		// cannot be invited at all. The page says so before the operator fills
		// the form in, the same way the decision page does.
		noDefaultAgreement: defaultTemplate === null
	};
};

/**
 * `deny` is not an error the operator has to fix — it is a block they have to
 * see and then confirm past. The rule rides along so the form can name it;
 * `note` is operator free text and this is the screen it already lives on.
 */
type InviteFailure = AdminActionFailure & {
	deny?: { ruleId: string; pattern: string; note: string | null };
};

const schema = z.object({
	// Optional, unlike the public request form: the operator is asserting
	// somebody else's identity and may legitimately know only the address.
	// Whatever they type is never allowed to overwrite what a returning prospect
	// declared for themselves — see `findOrCreateInvitedRequester`.
	name: z.string().trim().max(200).default(''),
	company: z.string().trim().max(200).default(''),
	termDays: z.coerce.number().int().min(1).max(3650)
});

// 254 characters is the longest address a mailbox can have; nothing longer is
// worth handing to whatever reads the domain label by label.
const address = z.string().email().max(254);

export const actions: Actions = {
	default: async (event) => {
		const db = getDb();
		const config = getConfig();
		const staff = event.locals.staff;
		if (!staff) error(403, 'Forbidden');

		const form = await event.request.formData();

		// One field for one address or many (`INVITE-BULK`), parsed by the same
		// function the form's domain preview runs, so what the operator was shown
		// is what is sent.
		const addresses = parseInviteAddresses(String(form.get('email') ?? ''));

		// Refused before anything is sent, rather than inviting the first fifty
		// and dropping the rest.
		if (addresses.length > MAX_BULK_INVITES) {
			return fail<InviteFailure>(400, { field: 'email', message: 'too_many' });
		}

		// One address is the single invitation exactly as before — its errors are
		// the form's, and a `deny` rule asks to be confirmed. Only several take
		// the bulk path, where each address is answered on its own line.
		const bulk = addresses.length > 1;

		if (!bulk && !address.safeParse(addresses[0] ?? '').success) {
			return fail<InviteFailure>(400, { field: 'email' });
		}

		const parsed = schema.safeParse({
			name: form.get('name') ?? '',
			company: form.get('company') ?? '',
			termDays: String(form.get('termDays') ?? '').trim() || undefined
		});

		// Not `invalidFail`: its plain `AdminActionFailure` would narrow the
		// action's union and drop `deny`, which the form reads.
		if (!parsed.success) {
			return fail<InviteFailure>(400, {
				field: String(parsed.error.issues[0]?.path[0] ?? 'termDays')
			});
		}

		// A name is one person's. Applied to every address it would be wrong for
		// all but one; dropped silently, the operator would believe it was kept.
		if (bulk && parsed.data.name) {
			return fail<InviteFailure>(400, { field: 'name', message: 'bulk' });
		}

		// Counted in addresses rather than submits, per staff member, and after
		// the checks above so a form that sends nothing spends nothing. The whole
		// submit is refused: inviting the first few of a paste would leave the
		// operator working out which.
		const budget = await consumeRateLimit(db, {
			key: rateLimitKey('invite', staff.id),
			limit: MAX_INVITES_PER_HOUR,
			windowSeconds: 60 * 60,
			cost: addresses.length
		});
		if (!budget.allowed) {
			return fail<InviteFailure>(429, { field: 'email', message: 'throttled' });
		}

		// The mail the invitee receives renders in it, so it is theirs rather than
		// the operator's — but an invitee has never told us which they read, and
		// the operator often knows. Hence a field, defaulted by the form to the
		// deployment's default locale.
		const requested = String(form.get('locale') ?? '');
		const locale = config.locales.includes(requested) ? requested : config.defaultLocale;

		// Everything but who: the same for every address of a bulk invitation.
		const shared = {
			company: parsed.data.company,
			locale,
			documentIds: form.getAll('documentIds').map(String).filter(Boolean),
			tiers: form.getAll('tiers').map(String).filter(Boolean),
			groupIds: form.getAll('groupIds').map(String).filter(Boolean),
			termDays: parsed.data.termDays,
			acceptanceDueDays: await acceptanceDueDays(db, config.ndaAcceptanceDueDays),
			staffUserId: staff.id,
			locales: config.locales,
			acceptanceScope: await acceptanceScope(db),
			defaultTemplateId: await defaultTemplateId(db),
			linkTtlMinutes: config.magicLinkTtlMinutes,
			baseUrl: config.baseUrl,
			organizationName: (await getBranding(db)).organizationName,
			ip: clientIp(event),
			ua: event.request.headers.get('user-agent')
		};

		// Not a redirect: the per-address result is the page's whole answer, and
		// nothing else records which of the pasted addresses now hold access.
		if (bulk) return { invited: await inviteRequesters(db, addresses, shared) };

		try {
			await inviteRequester(db, {
				...shared,
				email: addresses[0]!,
				name: parsed.data.name,
				// The checkbox only posts when it is ticked, and it carries the id of
				// the rule the warning named — so an operator confirming a block they
				// read cannot clear one written since.
				confirmedDenyRuleId: String(form.get('confirmDenyRuleId') ?? '') || null
			});
		} catch (cause) {
			// A colleague's `deny` rule covers this address. Not a refusal: the
			// operator keeps the authority §9.3's rules exist to ask for, so the
			// form shows the block and asks them to confirm it rather than
			// declining. 409 rather than 400 — nothing they typed is wrong.
			if (cause instanceof InviteDeniedByRule) {
				return fail<InviteFailure>(409, {
					field: 'deny',
					deny: {
						ruleId: cause.rule.id,
						pattern: cause.rule.pattern,
						note: cause.rule.note
					}
				});
			}
			// An empty scope, or one naming a document out of bounds. The
			// operator's to see, so it reports on the scope rather than 500ing.
			if (cause instanceof InviteRejected) return fail<InviteFailure>(400, { field: 'scope' });
			// An `nda`-tier scope with no default agreement configured (§4.4).
			if (cause instanceof DefaultTemplateMissing) {
				return fail<InviteFailure>(409, { field: 'scope' });
			}
			// An agreement nobody could be shown (§5.2). Refused here, where a
			// person is present, rather than at the click-through where one is not.
			if (cause instanceof RequirementNotRenderable) {
				return fail<InviteFailure>(409, { field: 'scope', message: 'unrenderable' });
			}
			throw cause;
		}

		// No audit event here: `inviteRequester` records it in the transaction
		// that mints the grant, so no invitation can exist unrecorded.
		redirect(303, localizePath('/admin/grants', event.locals.locale));
	}
};
