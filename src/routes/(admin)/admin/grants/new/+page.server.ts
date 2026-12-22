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
	InviteMailNotQueued,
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
		breadcrumb: m.admin_invite(),
		documents,
		groups,
		tiers: [...PHASE_TIERS],
		defaultTermDays,
		noDefaultAgreement: defaultTemplate === null,
		token: mintInviteToken(cookies.get(SESSION_COOKIE) ?? '', locals.staff?.id ?? '')
	};
};

type InviteFailure = AdminActionFailure & {
	deny?: { ruleId: string; pattern: string; note: string | null };
	token: string;
	remaining?: number;
	/** Read back only without JavaScript, where the refusal would otherwise empty the field. */
	entered?: Invitee[];
};

const schema = z.object({
	termDays: z.coerce.number().int().min(1).max(3650)
});

const detail = z.string().trim().max(200);

const typedInvitees = (form: FormData): Invitee[] =>
	parseInviteAddresses(String(form.get('addresses') ?? '')).map((email) => ({
		email,
		name: '',
		company: ''
	}));

/**
 * Each chip posts one `email`, `name` and `company`, so the n-th of each belong together.
 * `addresses` is the raw field: what is sent without JavaScript or before hydration.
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
		...typedInvitees(form)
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

		const people = invitees(form);
		const entered = people ?? typedInvitees(form);

		// A fresh token each time: the one sent may be spent, and an enhanced form keeps the page.
		const refuse = (status: number, failure: Omit<InviteFailure, 'token' | 'entered'>) =>
			fail<InviteFailure>(status, {
				...failure,
				entered,
				token: mintInviteToken(session ?? '', staff.id)
			});

		if (!people) return refuse(400, { field: 'invitee' });
		const addresses = people.map((invitee) => invitee.email);

		if (addresses.length > MAX_BULK_INVITES) {
			return refuse(400, { field: 'email', message: 'too_many' });
		}

		const bulk = addresses.length > 1;

		if (!bulk && !isInviteAddress(addresses[0] ?? '')) {
			return refuse(400, { field: 'email' });
		}

		const parsed = schema.safeParse({
			termDays: String(form.get('termDays') ?? '').trim() || undefined
		});

		if (!parsed.success) {
			return refuse(400, { field: String(parsed.error.issues[0]?.path[0] ?? 'termDays') });
		}

		const documentIds = form.getAll('documentIds').map(String).filter(Boolean);
		const tiers = form.getAll('tiers').map(String).filter(Boolean);
		const groupIds = form.getAll('groupIds').map(String).filter(Boolean);
		if (documentIds.length === 0 && tiers.length === 0 && groupIds.length === 0) {
			return refuse(400, { field: 'scope' });
		}

		const token = String(form.get('token') ?? '');
		if (!inviteTokenValid(session, staff.id, token)) {
			return refuse(400, { field: 'token', message: 'expired' });
		}
		// Atomic across replicas and before anything is sent, so of two posts of one form only one sends.
		if (!(await spendInviteToken(db, token))) {
			return refuse(409, { field: 'token', message: 'already_sent' });
		}

		const skipped = await skippedInvitations(db, addresses);

		const cost = addresses.length - skipped.size;
		const limit = { key: rateLimitKey('invite', staff.id), windowSeconds: 60 * 60 };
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

		const requested = String(form.get('locale') ?? '');
		const locale = config.locales.includes(requested) ? requested : config.defaultLocale;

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

		if (bulk) {
			const invited = await inviteRequesters(db, people, shared, skipped);
			const tried = invited.filter((outcome) => !skipped.has(outcome.email));
			await giveBack(tried.filter((outcome) => outcome.status !== 'invited').length);
			return { invited };
		}

		const single = (outcome: InviteOutcome) => ({ invited: [outcome] });
		const known = skipped.get(addresses[0]!);
		if (known) return single({ email: addresses[0]!, status: 'skipped', reason: known });

		try {
			await inviteRequester(db, {
				...shared,
				...people[0]!,
				// The id of the rule the warning named, so a confirmation cannot clear a rule written since.
				confirmedDenyRuleId: String(form.get('confirmDenyRuleId') ?? '') || null
			});
		} catch (cause) {
			if (cause instanceof InviteMailNotQueued) {
				console.error(cause);
				return single({ email: addresses[0]!, status: 'invited', mailQueued: false });
			}
			await giveBack(1);
			if (cause instanceof InviteSkipped) {
				return single({ email: addresses[0]!, status: 'skipped', reason: cause.reason });
			}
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
			if (cause instanceof InviteRejected) return refuse(400, { field: 'scope' });
			if (cause instanceof DefaultTemplateMissing) {
				return refuse(409, { field: 'scope', message: 'no_default' });
			}
			if (cause instanceof RequirementNotRenderable) {
				return refuse(409, { field: 'scope', message: 'unrenderable' });
			}
			throw cause;
		}

		redirect(303, localizePath('/admin/grants', event.locals.locale));
	}
};
