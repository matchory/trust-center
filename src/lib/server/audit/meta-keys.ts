/**
 * What each action may publish in `meta`. The log cannot be corrected and erasure clears only `ip`,
 * `ua` and `actor_id`, so a key here is permanent and must never carry requester personal data.
 */
export const META_KEYS: Record<string, readonly string[]> = {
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
		'requirements'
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
		'requirements'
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

	'scim_secret.created': [],
	'scim_secret.revoked': [],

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
	'document.reviewed': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.updated': [
		'name',
		'slug',
		'categoryId',
		'tier',
		'groupIds',
		'ownerStaffId',
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'document.translation.updated': ['name', 'locales'],
	'document.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'document.published': ['status', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.archived': ['status', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.unpublished': ['status', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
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
	'document_file.uploaded': [
		'documentId',
		'locale',
		'sha256',
		'filename',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'document_file.deleted': ['documentId', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.reordered': ['name', 'ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.pinned': ['slug', 'name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.unpinned': ['slug', 'name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.pins_set': ['pinned', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'stored_object.deleted': ['objectCount'],
	'document_category.created': ['name', 'slug'],
	'document_category.updated': ['name'],
	'document_category.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'document_category.deleted': ['name'],
	'document_category.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	'answer_category.created': ['name', 'slug'],
	'answer_category.updated': ['name'],
	'answer_category.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'answer_category.deleted': ['name'],
	'answer_category.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'answer.created': ['name', 'slug', 'categoryId', 'tier', 'imported'],
	'answer.updated': [
		'name',
		'slug',
		'categoryId',
		'published',
		'tier',
		'ownerStaffId',
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'answer.published': [
		'name',
		'slug',
		'categoryId',
		'published',
		'tier',
		'ownerStaffId',
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'answer.reviewed': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'answer.auto_send_approved': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'answer.auto_send_revoked': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'answer.variant_added': ['name', 'locale'],
	'answer.variant_deleted': ['name', 'locale'],
	'answer.references_set': ['name', 'count'],
	'answer.framework_refs_set': ['name', 'count'],
	'answer.translation.updated': ['name', 'locales'],
	'answer.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'answer.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'answer.reordered': ['name', 'ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	'certification.expiring': ['name', 'slug', 'validUntil', 'daysBefore'],
	'certification.expired': ['name', 'slug', 'validUntil', 'daysBefore'],
	'certification.created': ['name', 'slug', 'framework'],
	'certification.review_due': ['name', 'slug', 'dueOn', 'overdue'],
	'certification.reviewed': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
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
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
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
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'certification.translation.updated': ['name', 'locales'],
	'certification.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'certification.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'certification.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	'posture.created': ['name', 'slug'],
	'posture.updated': [
		'name',
		'slug',
		'status',
		'linkKind',
		'linkDocumentId',
		'linkSection',
		'linkUrl',
		'published',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'posture.published': [
		'name',
		'slug',
		'status',
		'linkKind',
		'linkDocumentId',
		'linkSection',
		'linkUrl',
		'published',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'posture.translation.updated': ['name', 'locales'],
	'posture.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'posture.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'posture.reordered': ['shown', 'hidden', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	'control.created': ['name', 'slug'],
	'control.review_due': ['name', 'slug', 'dueOn', 'overdue'],
	'control.reviewed': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'control.updated': [
		'name',
		'slug',
		'groupId',
		'status',
		'published',
		'evidenceIds',
		'ownerStaffId',
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'control.published': [
		'name',
		'slug',
		'groupId',
		'status',
		'published',
		'evidenceIds',
		'ownerStaffId',
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'control.translation.updated': ['name', 'locales'],
	'control.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'control.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'control_group.created': ['name', 'slug'],
	'control_group.updated': ['name'],
	'control_group.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'control.reordered': ['name', 'ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'control_group.deleted': ['name'],
	'control_group.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	'subprocessor.created': ['name', 'slug', 'country', 'domain'],
	'subprocessor.review_due': ['name', 'slug', 'dueOn', 'overdue'],
	'subprocessor.reviewed': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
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
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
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
		'reviewIntervalDays',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'subprocessor.translation.updated': ['name', 'locales'],
	'subprocessor.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'subprocessor.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'subprocessor.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// Never the logo's storage key.
	'subprocessor.logo_set': [
		'name',
		'contentType',
		'sha256',
		'source',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'subprocessor.logo_removed': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	'update.created': ['name', 'slug', 'kind'],
	'update.updated': [
		'name',
		'slug',
		'kind',
		'publishedAt',
		'subprocessorIds',
		'removedSubprocessorIds',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'update.published': [
		'name',
		'slug',
		'kind',
		'publishedAt',
		'subprocessorIds',
		'removedSubprocessorIds',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'update.translation.updated': ['name', 'locales'],
	'update.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'update.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	'nda_template.created': ['name', 'slug'],
	'nda_template.updated': ['name', 'slug'],
	'nda_template.translation.updated': ['name', 'locales'],
	'nda_template.translation_removed': [
		'name',
		'locales',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'nda_template_version.created': ['version', 'copiedFrom'],
	'nda_template_version.updated': ['locales', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'nda_template_version.translation_removed': ['locales'],
	'nda_template_version.published': ['confirmedVia', 'confirmedBy', 'pendingActionId'],
	'nda_template_version.retired': ['version', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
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
	'notification_channel.created': ['name', 'kind', 'patterns'],
	'notification_channel.updated': [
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

	'staff.disabled': ['reason'],
	'staff.enabled': ['reason'],
	'staff.role_changed': ['from', 'to'],
	'staff.role_removed': ['from']
};

/**
 * Written to the log but never published to consumers (the activity API, webhooks and channels). The
 * audit sink and the admin page show them, as they are the operator's own record.
 */
export const WITHHELD_META_KEYS: Record<string, readonly string[]> = {
	'staff.login.denied': ['oidcSub', 'email', 'groups'],
	'staff.login_failed': ['errorDescription']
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

	const declared = META_KEYS[action];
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
