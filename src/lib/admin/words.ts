import type { ScopeTier } from '#lib/access-types.ts';
import type { Scope } from '#lib/scopes.ts';
import type { ControlStatus, DocumentStatus } from '#lib/content-types.ts';
import type { AuditActor } from '#lib/server/audit/index.ts';
import type { StaffRole } from '#lib/server/auth/roles.ts';
import type { DeliveryStatus } from '#lib/server/egress/endpoints.ts';
import type { EgressFormat, SinkName } from '#lib/server/db/schema/index.ts';
import {
	CONTROL_STATUS_TONE as PORTAL_CONTROL_TONE,
	controlStatusLabel as portalControlStatusLabel
} from '#lib/portal/words.ts';
import { OPERATOR_DISABLE_REASON, STALE_DISABLE_REASON } from '#lib/egress-reasons.ts';
import { m } from '#lib/paraglide/messages.js';

/** As `audit-subject.ts`'s maps: the locale is threaded for the unit suite, which runs outside the request's locale storage. */
type MessageLocale = { locale?: 'de' | 'en' };

/*
 * The console's counterpart to `portal/words.ts`: a document's status read as
 * a word, never as the database value (`published` was once on every document
 * page, in English, whatever the locale). Functions, so each call resolves in
 * the request's locale.
 */
const STATUS: Record<DocumentStatus, () => string> = {
	draft: m.admin_content_state_draft,
	published: m.admin_content_state_published,
	archived: m.admin_document_status_archived
};

export function documentStatusLabel(status: DocumentStatus): string {
	return STATUS[status]();
}

/** The badge tone that goes with the word, so the list and the detail page agree. */
export const DOCUMENT_STATUS_TONE = {
	draft: 'warn',
	published: 'ok',
	archived: 'neutral'
} as const satisfies Record<DocumentStatus, string>;

/** Who acted, as the audit log's filter and column name them. */
const ACTOR: Record<AuditActor['type'], () => string> = {
	staff: m.admin_audit_actor_type_staff,
	'staff-unresolved': m.admin_audit_actor_type_staff_unresolved,
	requester: m.admin_audit_actor_type_requester,
	subscriber: m.admin_audit_actor_type_subscriber,
	system: m.admin_audit_actor_type_system,
	'api-token': m.admin_audit_actor_type_api_token,
	service: m.admin_audit_actor_type_service,
	scim: m.admin_audit_actor_type_scim
};

export function actorTypeLabel(type: AuditActor['type']): string {
	return ACTOR[type]();
}

/**
 * A control's status on the console: the portal's word for the statuses it
 * shows, so "implemented" keeps one translation; the console also edits
 * `not_applicable`, which the portal hides.
 */
export function controlStatusLabel(status: ControlStatus): string {
	return status === 'not_applicable'
		? m.admin_control_status_not_applicable()
		: portalControlStatusLabel(status);
}

/** The portal's tones, plus the one status only the console shows. */
export const CONTROL_STATUS_TONE = {
	...PORTAL_CONTROL_TONE,
	not_applicable: 'neutral'
} as const satisfies Record<ControlStatus, string>;

/**
 * A whole tier as part of a request's or grant's scope ("All restricted
 * documents"), which is a different sentence from the tier's own name that
 * `tierLabel` gives a document row.
 */
const SCOPE_TIER: Record<ScopeTier, (inputs?: Record<string, never>, o?: MessageLocale) => string> =
	{
		request: m.request_tier_request,
		nda: m.request_tier_nda
	};

export function scopeTierLabel(tier: ScopeTier, options?: MessageLocale): string {
	return SCOPE_TIER[tier](undefined, options);
}

const ROLE: Record<StaffRole, (inputs?: Record<string, never>, o?: MessageLocale) => string> = {
	admin: m.admin_role_admin,
	approver: m.admin_role_approver,
	contributor: m.admin_role_contributor
};

/** A staff role, as the console's sidebar and the audit log name it. */
export function staffRoleLabel(role: StaffRole, options?: MessageLocale): string {
	return ROLE[role](undefined, options);
}

/**
 * Why a webhook endpoint was switched off. The two reasons the system writes
 * read in the console's language; one an operator typed reads as typed.
 */
export function endpointDisabledReason(reason: string, options?: MessageLocale): string {
	if (reason === OPERATOR_DISABLE_REASON) {
		return m.admin_integrations_disabled_by_operator(undefined, options);
	}
	const hours = STALE_DISABLE_REASON.exec(reason)?.[1];

	return hours === undefined
		? reason
		: m.admin_integrations_disabled_stale({ hours: Number(hours) }, options);
}

const DELIVERY: Record<DeliveryStatus, () => string> = {
	pending: m.admin_integrations_outcome_pending,
	delivered: m.admin_integrations_outcome_delivered,
	failed: m.admin_integrations_outcome_failed,
	skipped: m.admin_integrations_outcome_skipped
};

/** A webhook delivery's outcome, as the integrations list names the last one. */
export function deliveryStatusLabel(status: DeliveryStatus): string {
	return DELIVERY[status]();
}

const FORMAT: Record<EgressFormat, () => string> = {
	generic: m.admin_integrations_format_generic,
	teams: m.admin_integrations_format_teams
};

/** A webhook endpoint's message format, by the name of what receives it. */
export function endpointFormatLabel(format: EgressFormat): string {
	return FORMAT[format]();
}

const SINK: Record<SinkName, () => string> = {
	s3: m.admin_auditsink_name_s3,
	syslog: m.admin_auditsink_name_syslog
};

/** An audit sink, by what it ships to rather than its configuration key. */
export function auditSinkLabel(sink: SinkName): string {
	return SINK[sink]();
}

const SCOPE: Record<Scope, () => string> = {
	'content:read': m.admin_api_client_scope_name_content_read,
	'content:write': m.admin_api_client_scope_name_content_write,
	'content:publish': m.admin_api_client_scope_name_content_publish,
	'activity:read': m.admin_api_client_scope_name_activity_read,
	'facts:write': m.admin_api_client_scope_name_facts_write
};

/** An API client's scope in words; the key is its contract and is shown beside it where set. */
export function apiScopeLabel(scope: Scope): string {
	return SCOPE[scope]();
}
