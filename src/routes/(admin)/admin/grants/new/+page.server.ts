import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { defaultGrantDays } from '#lib/server/access/grants.ts';
import { listGroups } from '#lib/server/access/groups.ts';
import {
	isInviteAddress,
	MAX_BULK_INVITES,
	MAX_INVITES_PER_HOUR,
	parseInviteAddresses
} from '#lib/admin/invite-addresses.ts';
import {
	InviteDeniedByRule,
	inviteRequester,
	inviteRequesters,
	InviteRejected,
	InviteSkipped,
	requestableDocuments,
	skippedInvitations,
	type Invitee,
	type InviteOutcome
} from '#lib/server/access/requests.ts';
import {
	inviteTokenValid,
	mintInviteToken,
	spendInviteToken
} from '#lib/server/admin/invite-token.ts';
import { SESSION_COOKIE } from '#lib/server/auth/session.ts';
import { PHASE_TIERS } from '#lib/server/access/scope.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { consumeRateLimitIfItFits, rateLimitKey, refundRateLimit } from '#lib/server/ratelimit.ts';
import { DefaultTemplateMissing, RequirementNotRenderable } from '#lib/server/nda/requirements.ts';
import { acceptanceDueDays, acceptanceScope, defaultTemplateId } from '#lib/server/nda/settings.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

/**
 * The invitation surface lives under `/admin/grants` rather than beside the
 * request queue, because what it produces *is* a grant: an operator looking for
 * "give this person access without waiting to be asked" looks at the list of
 * who holds access. `/admin/requests` is the queue of what prospects asked for,
 * and an invitation is never in it — no `access_request` row is written at all.
 */
export const load: PageServerLoad = async ({ locals, cookies }) => {
	const db = getDb();
	const config = getConfig();

	const [documents, groups, defaultTermDays, defaultTemplate] = await Promise.all([
		requestableDocuments(db, locals.locale),
		listGroups(db),
		defaultGrantDays(db, config.accessGrantDefaultDays),
		defaultTemplateId(db)
	]);

	return {
		// The page's own name, for the top bar's last crumb and the tab.
		breadcrumb: m.admin_invite(),
		documents,
		groups,
		tiers: [...PHASE_TIERS],
		defaultTermDays,
		// §4.4 fails closed, so an `nda`-tier scope with no default agreement
		// cannot be invited at all. The page says so before the operator fills
		// the form in, the same way the decision page does.
		noDefaultAgreement: defaultTemplate === null,
		// One per rendering of the form: a second POST of the same form sends
		// nothing (see the action). The layout guards the page, so a missing
		// staff session only ever mints a token no action will accept.
		token: mintInviteToken(cookies.get(SESSION_COOKIE) ?? '', locals.staff?.id ?? '')
	};
};

/**
 * `deny` is not an error the operator has to fix — it is a block they have to
 * see and then confirm past. The rule rides along so the form can name it;
 * `note` is operator free text and this is the screen it already lives on.
 */
type InviteFailure = AdminActionFailure & {
	deny?: { ruleId: string; pattern: string; note: string | null };
	/** The token the form sends next; see `refuse` in the action. */
	token: string;
	/** For `throttled`: how many addresses the hour still admits. */
	remaining?: number;
	/**
	 * Who the refused form named, so the page can put them back. Enhanced, the
	 * page keeps its own state and this goes unread; without JavaScript the page
	 * is rendered anew, and a refusal that also emptied the field would make the
	 * operator type every address again (and the `deny` confirmation would be a
	 * resend of nobody).
	 */
	entered?: Invitee[];
};

const schema = z.object({
	termDays: z.coerce.number().int().min(1).max(3650)
});

// Optional, unlike the public request form: the operator is asserting
// somebody else's identity and may legitimately know only the address.
// Whatever they type is never allowed to overwrite what a returning prospect
// declared for themselves — see `findOrCreateInvitedRequester`.
const detail = z.string().trim().max(200);

/**
 * Who the form invites, from its two sources.
 *
 * The address field's chips post one `email`, `name` and `company` each, in
 * that order and always all three, so the n-th of each belongs to the same
 * person; counts that differ mean a form this page did not render, and are
 * refused rather than paired up wrongly. Parallel repeated fields rather than
 * a JSON object per chip: they are read with `form.getAll` like every other
 * repeated field, and there is no second format to parse and validate.
 *
 * `addresses` is the field's own text: what a browser without JavaScript sends
 * (comma-separated, as `<input type="email" multiple>` takes them), what a
 * submit before the page has hydrated carries, and otherwise empty, because
 * the field turns each address into a chip as it is typed. It names nobody.
 *
 * Lowercased and deduplicated across both, first one kept, so one person
 * entered twice is invited once with the details given first.
 */
function invitees(form: FormData): Invitee[] | null {
	const emails = form.getAll('email').map(String);
	const names = form.getAll('name').map(String);
	const companies = form.getAll('company').map(String);
	if (names.length !== emails.length || companies.length !== emails.length) return null;

	const listed = [
		...emails.map((email, index) => ({
			email: email.trim().toLowerCase(),
			name: names[index]!,
			company: companies[index]!
		})),
		...parseInviteAddresses(String(form.get('addresses') ?? '')).map((email) => ({
			email,
			name: '',
			company: ''
		}))
	].filter((invitee) => invitee.email !== '');

	const seen = new Map<string, Invitee>();
	for (const invitee of listed) {
		const name = detail.safeParse(invitee.name);
		const company = detail.safeParse(invitee.company);
		if (!name.success || !company.success) return null;
		if (!seen.has(invitee.email)) {
			seen.set(invitee.email, { ...invitee, name: name.data, company: company.data });
		}
	}
	return [...seen.values()];
}

export const actions: Actions = {
	default: async (event) => {
		const db = getDb();
		const config = getConfig();
		const staff = event.locals.staff;
		if (!staff) error(403, 'Forbidden');

		const form = await readForm(event.request);
		const session = event.cookies.get(SESSION_COOKIE);

		// One person or many (`INVITE-BULK`), each with their own name and
		// company. Read first, so every refusal below can hand them back.
		const people = invitees(form);
		const entered =
			people ??
			parseInviteAddresses(String(form.get('addresses') ?? '')).map((email) => ({
				email,
				name: '',
				company: ''
			}));

		// Every refusal carries a fresh token for the form's next submit: the
		// one it sent may have been spent, and an enhanced form keeps the page,
		// so the token the page loaded with would answer "already sent".
		const refuse = (status: number, failure: Omit<InviteFailure, 'token' | 'entered'>) =>
			fail<InviteFailure>(status, {
				...failure,
				entered,
				token: mintInviteToken(session ?? '', staff.id)
			});

		if (!people) return refuse(400, { field: 'invitee' });
		const addresses = people.map((invitee) => invitee.email);

		// Refused before anything is sent, rather than inviting the first fifty
		// and dropping the rest.
		if (addresses.length > MAX_BULK_INVITES) {
			return refuse(400, { field: 'email', message: 'too_many' });
		}

		// One address is the single invitation exactly as before — its errors are
		// the form's, and a `deny` rule asks to be confirmed. Only several take
		// the bulk path, where each address is answered on its own line.
		const bulk = addresses.length > 1;

		if (!bulk && !isInviteAddress(addresses[0] ?? '')) {
			return refuse(400, { field: 'email' });
		}

		const parsed = schema.safeParse({
			termDays: String(form.get('termDays') ?? '').trim() || undefined
		});

		// Not `invalidFail`: its plain `AdminActionFailure` would narrow the
		// action's union and drop `deny`, which the form reads.
		if (!parsed.success) {
			return refuse(400, { field: String(parsed.error.issues[0]?.path[0] ?? 'termDays') });
		}

		// Nothing to grant is refused here, before the token and the hour's limit
		// are spent on a submit that could send nothing to anyone.
		const documentIds = form.getAll('documentIds').map(String).filter(Boolean);
		const tiers = form.getAll('tiers').map(String).filter(Boolean);
		const groupIds = form.getAll('groupIds').map(String).filter(Boolean);
		if (documentIds.length === 0 && tiers.length === 0 && groupIds.length === 0) {
			return refuse(400, { field: 'scope' });
		}

		// A token minted for this staff member's session within the hour. Checked
		// after the fields, so a mistyped address is answered as one, and spent
		// only here, once nothing but sending is left: a refusal above sent
		// nothing, and with JavaScript its corrected resend carries the same
		// token.
		const token = String(form.get('token') ?? '');
		if (!inviteTokenValid(session, staff.id, token)) {
			return refuse(400, { field: 'token', message: 'expired' });
		}
		// Spent before anything is sent and atomically across replicas, so of
		// two posts of one form (a double click without JavaScript, a resent
		// request) exactly one sends.
		if (!(await spendInviteToken(db, token))) {
			return refuse(409, { field: 'token', message: 'already_sent' });
		}

		// Addresses that already hold access, or have asked for it, are not
		// invited again and are not counted: a paste overlapping last week's
		// spends the limit on the new addresses only. `inviteRequesters` is told
		// which, so an address the limit did not count is never invited.
		const skipped = await skippedInvitations(db, addresses);

		// Counted in addresses rather than submits, per staff member, and after
		// the checks above so a form that sends nothing spends nothing. The whole
		// submit is refused, and the refusal spends nothing either, so what is
		// left this hour can still be sent: inviting the first few of a paste
		// would leave the operator working out which.
		const cost = addresses.length - skipped.size;
		const limit = { key: rateLimitKey('invite', staff.id), windowSeconds: 60 * 60 };
		// An address refused or found already holding access once its turn came
		// was counted above and sent nothing, so it is given back.
		const giveBack = (count: number) => refundRateLimit(db, { ...limit, cost: count });
		if (cost > 0) {
			const budget = await consumeRateLimitIfItFits(db, {
				...limit,
				limit: MAX_INVITES_PER_HOUR,
				cost
			});
			if (!budget.allowed) {
				return refuse(429, { field: 'email', message: 'throttled', remaining: budget.remaining });
			}
		}

		// The mail the invitee receives renders in it, so it is theirs rather than
		// the operator's — but an invitee has never told us which they read, and
		// the operator often knows. Hence a field, defaulted by the form to the
		// deployment's default locale.
		const requested = String(form.get('locale') ?? '');
		const locale = config.locales.includes(requested) ? requested : config.defaultLocale;

		// Everything but who: the same for every address of a bulk invitation.
		const shared = {
			locale,
			documentIds,
			tiers,
			groupIds,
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
		if (bulk) {
			const invited = await inviteRequesters(db, people, shared, skipped);
			const tried = invited.filter((outcome) => !skipped.has(outcome.email));
			await giveBack(tried.filter((outcome) => outcome.status !== 'invited').length);
			return { invited };
		}

		// Answered on the result list, like a bulk line: the form shows which of
		// the two it was, and there is nothing to correct.
		const single = (outcome: InviteOutcome) => ({ invited: [outcome] });
		const known = skipped.get(addresses[0]!);
		if (known) return single({ email: addresses[0]!, status: 'skipped', reason: known });

		try {
			await inviteRequester(db, {
				...shared,
				...people[0]!,
				// The checkbox only posts when it is ticked, and it carries the id of
				// the rule the warning named — so an operator confirming a block they
				// read cannot clear one written since.
				confirmedDenyRuleId: String(form.get('confirmDenyRuleId') ?? '') || null
			});
		} catch (cause) {
			await giveBack(1);
			if (cause instanceof InviteSkipped) {
				return single({ email: addresses[0]!, status: 'skipped', reason: cause.reason });
			}
			// A colleague's `deny` rule covers this address. Not a refusal: the
			// operator keeps the authority §9.3's rules exist to ask for, so the
			// form shows the block and asks them to confirm it rather than
			// declining. 409 rather than 400 — nothing they typed is wrong.
			if (cause instanceof InviteDeniedByRule) {
				return refuse(409, {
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
			if (cause instanceof InviteRejected) return refuse(400, { field: 'scope' });
			// An `nda`-tier scope with no default agreement configured (§4.4).
			if (cause instanceof DefaultTemplateMissing) {
				return refuse(409, { field: 'scope' });
			}
			// An agreement nobody could be shown (§5.2). Refused here, where a
			// person is present, rather than at the click-through where one is not.
			if (cause instanceof RequirementNotRenderable) {
				return refuse(409, { field: 'scope', message: 'unrenderable' });
			}
			throw cause;
		}

		// No audit event here: `inviteRequester` records it in the transaction
		// that mints the grant, so no invitation can exist unrecorded.
		redirect(303, localizePath('/admin/grants', event.locals.locale));
	}
};
