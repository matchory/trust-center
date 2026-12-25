import type { AccessRuleAction, ScopeTier } from '#lib/access-types.ts';
import type { Scope } from '#lib/scopes.ts';
import type { ControlStatus } from '#lib/content-types.ts';
import type { AuditActor } from '#lib/server/audit/index.ts';
import type { StaffRole } from '#lib/server/auth/roles.ts';
import type { DeliveryStatus } from '#lib/server/egress/endpoints.ts';
import type { ChannelKind, SinkName } from '#lib/server/db/schema/index.ts';
import {
	CONTROL_STATUS_TONE as PORTAL_CONTROL_TONE,
	controlStatusLabel as portalControlStatusLabel
} from '#lib/portal/words.ts';
import {
	GONE_DISABLE_REASON,
	OPERATOR_DISABLE_REASON,
	STALE_DISABLE_REASON
} from '#lib/egress-reasons.ts';
import type { NotificationTopic } from '#lib/notification-topics.ts';
import { m } from '#lib/paraglide/messages.js';

type MessageLocale = { locale?: 'de' | 'en' };

export const RULE_ACTION: Record<AccessRuleAction, () => string> = {
	auto_approve: m.admin_rule_action_auto_approve,
	review: m.admin_rule_action_review,
	deny: m.admin_rule_action_deny
};

const ACTOR: Record<AuditActor['type'], () => string> = {
	staff: m.admin_audit_actor_type_staff,
	'staff-unresolved': m.admin_audit_actor_type_staff_unresolved,
	requester: m.admin_audit_actor_type_requester,
	subscriber: m.admin_audit_actor_type_subscriber,
	system: m.admin_audit_actor_type_system,
	service: m.admin_audit_actor_type_service,
	scim: m.admin_audit_actor_type_scim
};

export function actorTypeLabel(type: AuditActor['type']): string {
	return ACTOR[type]();
}

export function controlStatusLabel(status: ControlStatus): string {
	return status === 'not_applicable'
		? m.admin_control_status_not_applicable()
		: portalControlStatusLabel(status);
}

export const CONTROL_STATUS_TONE = {
	...PORTAL_CONTROL_TONE,
	not_applicable: 'neutral'
} as const satisfies Record<ControlStatus, string>;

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

export function staffRoleLabel(role: StaffRole, options?: MessageLocale): string {
	return ROLE[role](undefined, options);
}

export function endpointDisabledReason(reason: string, options?: MessageLocale): string {
	if (reason === OPERATOR_DISABLE_REASON) {
		return m.admin_integrations_disabled_by_operator(undefined, options);
	}
	if (reason === GONE_DISABLE_REASON) return m.admin_integrations_disabled_gone(undefined, options);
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

export function deliveryStatusLabel(status: DeliveryStatus): string {
	return DELIVERY[status]();
}

const CHANNEL: Record<ChannelKind, () => string> = {
	slack: m.admin_channels_kind_slack,
	teams: m.admin_channels_kind_teams
};

export function channelKindLabel(kind: ChannelKind): string {
	return CHANNEL[kind]();
}

const TOPIC: Record<NotificationTopic, () => string> = {
	requests_waiting: m.admin_channels_topic_requests_waiting,
	requests_decided: m.admin_channels_topic_requests_decided,
	access: m.admin_channels_topic_access,
	agreements: m.admin_channels_topic_agreements,
	downloads: m.admin_channels_topic_downloads,
	expiry: m.admin_channels_topic_expiry,
	reviews: m.admin_channels_topic_reviews
};

export function notificationTopicLabel(topic: NotificationTopic): string {
	return TOPIC[topic]();
}

const SINK: Record<SinkName, () => string> = {
	s3: m.admin_auditsink_name_s3,
	syslog: m.admin_auditsink_name_syslog
};

export function auditSinkLabel(sink: SinkName): string {
	return SINK[sink]();
}

const SCOPE: Record<Scope, () => string> = {
	'content:read': m.admin_api_client_scope_name_content_read,
	'content:write': m.admin_api_client_scope_name_content_write,
	'content:publish': m.admin_api_client_scope_name_content_publish,
	'activity:read': m.admin_api_client_scope_name_activity_read,
	'facts:write': m.admin_api_client_scope_name_facts_write,
	'insights:read': m.admin_api_client_scope_name_insights_read
};

export function apiScopeLabel(scope: Scope): string {
	return SCOPE[scope]();
}

const SCOPE_HINT: Record<Scope, () => string> = {
	'content:read': m.admin_api_client_scope_hint_content_read,
	'content:write': m.admin_api_client_scope_hint_content_write,
	'content:publish': m.admin_api_client_scope_hint_content_publish,
	'activity:read': m.admin_api_client_scope_hint_activity_read,
	'facts:write': m.admin_api_client_scope_hint_facts_write,
	'insights:read': m.admin_api_client_scope_hint_insights_read
};

export function apiScopeHint(scope: Scope): string {
	return SCOPE_HINT[scope]();
}
