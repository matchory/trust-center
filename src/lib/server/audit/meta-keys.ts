/**
 * What each action may publish in `meta`. No erasure reaches it, so a key here must never carry
 * requester personal data, nor an id that leads to it: a requester's or an acceptance's. Who
 * confirmed an agent's call is not listed: `recordEvents` adds it to any action.
 */
export const META_KEYS = {
	'access_request.submitted': ['documentCount', 'tiers'],
	'access_request.pending': ['ruleId', 'domain', 'grantId', 'blockedBy', 'labelFiltered'],
	'access_request.approved': [
		'ruleId',
		'domain',
		'grantId',
		'blockedBy',
		'labelFiltered',
		'tiers',
		'groupIds',
		'termDays',
		'documentCount',
		'requirements',
		'via'
	],
	'access_request.denied': [
		'ruleId',
		'domain',
		'grantId',
		'blockedBy',
		'labelFiltered',
		'tiers',
		'groupIds',
		'termDays',
		'documentCount',
		'requirements',
		'via'
	],
	'access_request.closed': [],
	'access_request.info_requested': [
		'domain',
		'grantId',
		'tiers',
		'groupIds',
		'termDays',
		'documentCount',
		'requirements'
	],

	// `confirmedDenyRuleId` is the `deny` rule the operator invited past; only its id, as the note is
	// free text.
	'access_grant.invited': [
		'domain',
		'tiers',
		'groupIds',
		'termDays',
		'documentCount',
		'requirements',
		'confirmedDenyRuleId'
	],
	'access_grant.revoked': [],
	'access_grant.agreement_waived': ['templateId'],
	'access_grant.activated': ['termDays', 'reason', 'templateIds'],
	'access_grant.closed': ['reason'],
	// No keys: the address that asked is personal data.
	'requester.sign_in_requested': [],
	'requester.signed_in': [],
	'requester.signed_out': [],
	'requester.answers_viewed': ['answerCount', 'locale', 'tiers'],
	'requester.purged': ['eventsPseudonymized'],

	// `noteLength`, not the note: it is free text, which could never be redacted here.
	'access_rule.created': [
		'pattern',
		'action',
		'tiers',
		'priority',
		'requiredLabelId',
		'noteLength'
	],
	'access_rule.updated': [
		'pattern',
		'action',
		'tiers',
		'priority',
		'requiredLabelId',
		'noteLength'
	],
	'access_rule.deleted': [
		'pattern',
		'action',
		'tiers',
		'priority',
		'requiredLabelId',
		'noteLength'
	],

	'label.created': ['key', 'name'],
	'label.updated': ['key', 'name'],
	'label.deleted': [],
	'api.fact.asserted': ['pattern', 'label'],
	'api.fact.retracted': ['pattern', 'label'],
	'api.fact.deleted': ['pattern'],

	// Never a secret or key, nor the value a refused caller presented.
	'service_principal.created': ['name', 'scopes', 'labelIds'],
	'service_principal.updated': ['name', 'scopes', 'previousScopes', 'labelIds'],
	'service_principal.disabled': [],
	'service_principal.enabled': [],
	'service_principal.credential_added': ['credentialId', 'kind', 'expiresAt'],
	'service_principal.credential_revoked': ['credentialId'],
	'service_principal.token_issued': ['scopes'],
	'service_principal.token_revoked': [],
	'service_principal.access_token_refused': ['reason'],

	'mail.resent': ['template'],

	'scim_secret.created': [],
	'scim_secret.revoked': [],
	'scim_user.deactivation_unmatched': ['userName'],

	'pending_action.confirmed': ['operation', 'confirmedVia'],
	'pending_action.failed': ['operation', 'confirmedVia', 'error'],
	// The client's host and the issuer URL, never a token, an assertion or a person.
	'oauth_client.registered': ['name', 'clientHost'],
	'oauth_client.secret_replaced': ['name', 'clientHost'],
	'oauth_client.redirect_set': ['name', 'clientHost'],
	'oauth_client.deleted': ['name', 'clientHost'],
	'oauth_grant.created': ['clientHost', 'resource', 'issuer'],
	'oauth_grant.revoked': ['clientHost', 'resource', 'reason'],
	'oauth_grant.reallowed': ['clientHost', 'resource'],
	'oauth_grant.assertion_exchanged': ['clientHost', 'issuer'],
	'oauth_grant.refresh_reissued': ['clientHost'],
	'oauth_grant.denied': ['clientHost', 'resource'],
	'oauth_grant.code_exchanged': ['clientHost'],
	'oauth_grant.code_exchange_refused': ['clientHost', 'reason'],
	'oauth_grant.token_refreshed': ['clientHost'],
	'oauth_grant.refresh_refused': ['clientHost', 'reason'],
	'oauth_grant.access_token_refused': ['clientHost', 'reason'],
	'mcp.call_refused': ['operation', 'clientHost'],
	'api_v2.call_refused': ['operation', 'clientHost', 'scope'],
	'pending_action.rejected': ['operation', 'reason'],

	'access_group.created': ['name', 'slug', 'position'],
	'access_group.updated': ['name', 'slug', 'position', 'ndaTemplateId'],
	'access_group.translation.updated': ['name', 'locales'],
	'access_group.translation_removed': ['name', 'locales'],
	'access_group.deleted': ['name', 'slug', 'documentCount'],
	'access_group.members.updated': ['name', 'slug', 'added', 'removed'],
	// `*.reordered`: `ids` is the whole list in the order written.
	'access_group.reordered': ['ids'],

	'document.expiring': [
		'name',
		'slug',
		'validUntil',
		'daysBefore',
		'documentId',
		'locale',
		'version'
	],
	'document.expired': [
		'name',
		'slug',
		'validUntil',
		'daysBefore',
		'documentId',
		'locale',
		'version'
	],
	'document.created': ['name', 'slug', 'tier'],
	'document.review_due': ['name', 'slug', 'dueOn', 'overdue'],
	'document.reviewed': ['name'],
	'document.updated': [
		'name',
		'slug',
		'categoryId',
		'tier',
		'groupIds',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'document.translation.updated': ['name', 'locales'],
	'document.translation_removed': ['name', 'locales'],
	'document.published': ['status'],
	'document.archived': ['status'],
	'document.unpublished': ['status'],
	'document.deleted': ['name', 'files'],
	'document.downloaded': [
		'documentId',
		'locale',
		'version',
		'sha256',
		'tier',
		'watermarked',
		'deliveryId'
	],
	'document_file.uploaded': ['documentId', 'locale', 'sha256', 'filename'],
	'document_file.deleted': ['documentId'],
	'document.reordered': ['name', 'ids'],
	'document.pinned': ['slug', 'name'],
	'document.unpinned': ['slug', 'name'],
	'document.pins_set': ['pinned'],
	'stored_object.deleted': ['objectCount'],
	'document_category.created': ['name', 'slug'],
	'document_category.updated': ['name'],
	'document_category.translation_removed': ['name', 'locales'],
	'document_category.deleted': ['name'],
	'document_category.reordered': ['ids'],

	'answer_category.created': ['name', 'slug'],
	'answer_category.updated': ['name'],
	'answer_category.translation_removed': ['name', 'locales'],
	'answer_category.deleted': ['name'],
	'answer_category.reordered': ['ids'],
	'answer.created': ['name', 'slug', 'categoryId', 'tier', 'imported'],
	'answer.updated': [
		'name',
		'slug',
		'categoryId',
		'published',
		'tier',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'answer.published': [
		'name',
		'slug',
		'categoryId',
		'published',
		'tier',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'answer.withdrawn': [
		'name',
		'slug',
		'categoryId',
		'published',
		'tier',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'answer.reviewed': ['name'],
	'answer.auto_send_approved': ['name'],
	'answer.auto_send_revoked': ['name'],
	'answer.variant_added': ['name', 'locale'],
	'answer.variant_deleted': ['name', 'locale'],
	'answer.references_set': ['name', 'count'],
	'answer.framework_refs_set': ['name', 'count'],
	'answer.translation.updated': ['name', 'locales'],
	'answer.translation_removed': ['name', 'locales'],
	'answer.deleted': ['name'],
	'answer.reordered': ['name', 'ids'],

	'certification.expiring': ['name', 'slug', 'validUntil', 'daysBefore'],
	'certification.expired': ['name', 'slug', 'validUntil', 'daysBefore'],
	'certification.created': ['name', 'slug', 'framework'],
	'certification.review_due': ['name', 'slug', 'dueOn', 'overdue'],
	'certification.reviewed': ['name'],
	'certification.updated': [
		'name',
		'slug',
		'framework',
		'issuer',
		'published',
		'certificateDocumentId',
		'validFrom',
		'validUntil',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'certification.published': [
		'name',
		'slug',
		'framework',
		'issuer',
		'published',
		'certificateDocumentId',
		'validFrom',
		'validUntil',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'certification.withdrawn': [
		'name',
		'slug',
		'framework',
		'issuer',
		'published',
		'certificateDocumentId',
		'validFrom',
		'validUntil',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'certification.translation.updated': ['name', 'locales'],
	'certification.translation_removed': ['name', 'locales'],
	'certification.deleted': ['name'],
	'certification.reordered': ['ids'],

	'posture.created': ['name', 'slug'],
	'posture.updated': [
		'name',
		'slug',
		'status',
		'linkKind',
		'linkDocumentId',
		'linkSection',
		'linkUrl',
		'published'
	],
	'posture.published': [
		'name',
		'slug',
		'status',
		'linkKind',
		'linkDocumentId',
		'linkSection',
		'linkUrl',
		'published'
	],
	'posture.withdrawn': [
		'name',
		'slug',
		'status',
		'linkKind',
		'linkDocumentId',
		'linkSection',
		'linkUrl',
		'published'
	],
	'posture.translation.updated': ['name', 'locales'],
	'posture.translation_removed': ['name', 'locales'],
	'posture.deleted': ['name'],
	'posture.reordered': ['shown', 'hidden'],

	'control.created': ['name', 'slug'],
	'control.review_due': ['name', 'slug', 'dueOn', 'overdue'],
	'control.reviewed': ['name'],
	'control.updated': [
		'name',
		'slug',
		'groupId',
		'status',
		'published',
		'evidenceIds',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'control.published': [
		'name',
		'slug',
		'groupId',
		'status',
		'published',
		'evidenceIds',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'control.withdrawn': [
		'name',
		'slug',
		'groupId',
		'status',
		'published',
		'evidenceIds',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'control.translation.updated': ['name', 'locales'],
	'control.translation_removed': ['name', 'locales'],
	'control.deleted': ['name'],
	'control_group.created': ['name', 'slug'],
	'control_group.updated': ['name'],
	'control_group.translation_removed': ['name', 'locales'],
	'control.reordered': ['name', 'ids'],
	'control_group.deleted': ['name'],
	'control_group.reordered': ['ids'],

	'subprocessor.created': ['name', 'slug', 'country', 'domain'],
	'subprocessor.review_due': ['name', 'slug', 'dueOn', 'overdue'],
	'subprocessor.reviewed': ['name'],
	'subprocessor.updated': [
		'slug',
		'name',
		'legalEntity',
		'country',
		'region',
		'domain',
		'published',
		'hostingProvider',
		'dpaUrl',
		'startedAt',
		'endedAt',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'subprocessor.published': [
		'slug',
		'name',
		'legalEntity',
		'country',
		'region',
		'domain',
		'published',
		'hostingProvider',
		'dpaUrl',
		'startedAt',
		'endedAt',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'subprocessor.withdrawn': [
		'slug',
		'name',
		'legalEntity',
		'country',
		'region',
		'domain',
		'published',
		'hostingProvider',
		'dpaUrl',
		'startedAt',
		'endedAt',
		'ownerStaffId',
		'reviewIntervalDays'
	],
	'subprocessor.translation.updated': ['name', 'locales'],
	'subprocessor.translation_removed': ['name', 'locales'],
	'subprocessor.deleted': ['name'],
	'subprocessor.reordered': ['ids'],
	// Never the logo's storage key.
	'subprocessor.logo_set': ['name', 'contentType', 'sha256', 'source'],
	'subprocessor.logo_removed': ['name'],

	'update.created': ['name', 'slug', 'kind'],
	'update.updated': [
		'name',
		'slug',
		'kind',
		'publishedAt',
		'subprocessorIds',
		'removedSubprocessorIds'
	],
	'update.published': [
		'name',
		'slug',
		'kind',
		'publishedAt',
		'subprocessorIds',
		'removedSubprocessorIds'
	],
	'update.withdrawn': [
		'name',
		'slug',
		'kind',
		'publishedAt',
		'subprocessorIds',
		'removedSubprocessorIds'
	],
	'update.translation.updated': ['name', 'locales'],
	'update.translation_removed': ['name', 'locales'],
	'update.deleted': ['name'],

	'nda_template.created': ['name', 'slug'],
	'nda_template.updated': ['name', 'slug'],
	'nda_template.translation.updated': ['name', 'locales'],
	'nda_template.translation_removed': ['name', 'locales'],
	'nda_template_version.created': ['version', 'copiedFrom'],
	'nda_template_version.updated': ['locales'],
	'nda_template_version.translation_removed': ['locales'],
	'nda_template_version.published': [],
	'nda_template_version.retired': ['version'],
	'nda_acceptance.recorded': ['templateId', 'versionId'],
	'nda_record.downloaded': ['slug', 'version'],

	'access_report.generated': ['requesterCount', 'grantCount', 'acceptanceCount', 'downloadCount'],
	// The filter and the row count, never the rows: they hold personal data.
	'audit_export.generated': [
		'filterAction',
		'filterActorType',
		'filterSubjectType',
		'filterDocumentId',
		'filterTier',
		'since',
		'from',
		'to',
		'rowCount'
	],
	'request_export.generated': ['segment', 'narrowedBy', 'from', 'to', 'rowCount'],

	'settings.access.updated': [
		'grantDefaultDays',
		'defaultTemplateId',
		'acceptanceScope',
		'acceptanceDueDays'
	],
	'settings.access.response_time_set': ['responseTimeDays'],
	'settings.access.personal_email_notice_set': ['refusesPersonalEmail'],
	'settings.access.restricted_answers_set': ['showsRestrictedAnswers'],
	'settings.agents.review_set': ['review'],
	'settings.branding.updated': ['changed', 'logoReplaced'],

	// Never the URL: it can hold a secret.
	'event_endpoint.created': ['name', 'kind', 'patterns'],
	'event_endpoint.updated': [
		'name',
		'kind',
		'patterns',
		'enabled',
		'reason',
		'skippedBacklog',
		'secretVersion'
	],
	'event_endpoint.deleted': ['name', 'kind'],
	'event_endpoint.disabled': ['name', 'kind', 'reason', 'lastStatusCode'],
	'notification_channel.created': ['name', 'kind', 'patterns', 'decisions'],
	'notification_channel.updated': [
		'decisions',
		'name',
		'kind',
		'patterns',
		'enabled',
		'reason',
		'skippedBacklog'
	],
	'notification_channel.deleted': ['name', 'kind'],
	'notification_channel.disabled': ['name', 'kind', 'reason', 'lastStatusCode'],

	'subscription.requested': ['topicCount'],
	'subscription.confirmed': [],
	'subscription.topics_changed': ['topicCount', 'locale'],
	'subscription.unsubscribed': [],

	// `oidcSub`, `email` and `groups` are staff data for access reviews, withheld from consumers
	// below.
	'staff.login_failed': ['reason', 'error', 'errorDescription', 'hasSub', 'hasEmail'],
	'staff.login_failures_suppressed': ['kind', 'limit'],
	'staff.login.denied': ['oidcSub', 'email', 'groups', 'reason', 'role'],
	'staff.login.succeeded': ['role'],
	'staff.logout': [],

	'staff.access_ended': [],
	'chat_account.linked': ['kind'],
	'chat_account.unlinked': ['kind'],
	'staff.disabled': ['reason'],
	'staff.enabled': ['reason'],
	'staff.role_changed': ['from', 'to'],
	'staff.role_removed': ['from']
} as const satisfies Record<string, readonly string[]>;

export type AuditAction = keyof typeof META_KEYS;

/**
 * Written to the log but never published to consumers (the activity API, webhooks and channels). The
 * audit sink and the admin page show them, as they are the operator's own record.
 */
export const WITHHELD_META_KEYS: Record<string, readonly string[]> = {
	'staff.login.denied': ['oidcSub', 'email', 'groups'],
	'staff.login_failed': ['errorDescription'],
	'scim_user.deactivation_unmatched': ['userName']
};

/**
 * For `meta` as an object; the activity API does the same in SQL, since parsing would lose numeric
 * precision.
 */
export function withholdMeta<T extends Record<string, unknown>>(
	action: string,
	meta: T
): Record<string, unknown> {
	const withheld = WITHHELD_META_KEYS[action];
	if (withheld === undefined) return meta;

	const published: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(meta)) {
		if (!withheld.includes(key)) published[key] = value;
	}

	return published;
}

/** Names of dropped keys, never values. */
export const DROPPED_KEYS_META_KEY = 'metaKeysDropped';

export class MetaKeyNotDeclared extends Error {
	constructor(
		readonly action: string,
		readonly keys: readonly string[]
	) {
		super(
			`audit action '${action}' published no declaration for meta key(s) ` +
				`${keys.map((key) => `'${key}'`).join(', ')}. ` +
				'They were dropped. Declare them in src/lib/server/audit/meta-keys.ts ' +
				'(one line, in META_KEYS under this action) if they carry no requester ' +
				'personal data, or stop sending them.'
		);
		this.name = 'MetaKeyNotDeclared';
	}
}

export interface MetaFreezeResult {
	meta: Record<string, unknown> | null;
	dropped: string[];
}

/**
 * An undeclared key is dropped and named in the row: refusing the write would fail an operator's
 * action. Unknown actions pass through; a unit test keeps them out of `src/`.
 */
export function applyMetaFreeze(
	action: string,
	meta: Record<string, unknown> | undefined
): MetaFreezeResult {
	if (meta === undefined) return { meta: null, dropped: [] };

	const declared = (META_KEYS as Record<string, readonly string[]>)[action];
	if (declared === undefined) return { meta, dropped: [] };

	const allowed = new Set<string>(declared);
	const kept: Record<string, unknown> = {};
	const dropped: string[] = [];

	for (const [key, value] of Object.entries(meta)) {
		if (allowed.has(key) || key === DROPPED_KEYS_META_KEY) kept[key] = value;
		else dropped.push(key);
	}

	if (dropped.length > 0) kept[DROPPED_KEYS_META_KEY] = dropped;

	return { meta: kept, dropped };
}

/** Throws everywhere but in production, where an operator's action must still succeed. */
export function reportUndeclaredMetaKeys(action: string, dropped: readonly string[]): void {
	const error = new MetaKeyNotDeclared(action, dropped);
	console.error(error.message);
	if (process.env.NODE_ENV !== 'production') throw error;
}
