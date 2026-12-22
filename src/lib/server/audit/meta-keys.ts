/**
 * What each audit action may publish in `meta` — the freeze the inbound API
 * design deferred (inbound API spec §12.4).
 *
 * `meta` is a **published** shape. `activity:read` serves it key for key except
 * for the withhold list below (spec §7.2), `audit_event` can never be deleted
 * from or corrected (drizzle/0003, 0004), and the requester-erasure path may
 * only clear `ip`, `ua` and `actor_id`. A key that reaches this column is
 * therefore published permanently, to every `activity:read` consumer, outside
 * the erasure path.
 *
 * Before this file that was true *by construction*: nine content editors spread
 * a Zod parse result straight into `meta`, so adding a field to any of their
 * schemas published it with nothing anywhere to notice.
 *
 * ## Declaring a key
 *
 * Add its name to that action's array below. That is the whole procedure — one
 * line, in one place. Both guards name the action and the key for you when they
 * fail: `tests/unit/audit-meta-keys.test.ts` statically, and
 * `MetaKeyNotDeclared` at the write.
 *
 * ## What a key may carry
 *
 * No requester personal data — the audit log's invariant is that it appears
 * only in `ip`, `ua` and `actor_id`, because those three are the only columns
 * `purgeRequester` is allowed to clear. A company domain, a rule pattern, a
 * template id or a count is configuration or company data and is fine.
 * `staff.login.*` carries *staff* identity deliberately and permanently: spec
 * §10 restricts *requester* data only, and `src/routes/auth/sso/callback/+server.ts`
 * records why an access review needs the IdP claims of a login it refused.
 * Those keys are **written but never published** — see `WITHHELD_META_KEYS`
 * below, which is the other half of this declaration and lives here so that a
 * reader cannot find one without the other.
 *
 * ## What this is not
 *
 * A redesign. Every entry below is what the corresponding call site emits
 * today, with one deliberate exception recorded at `access_rule.*`: the
 * operator note body is no longer published, only its length.
 */
export const META_KEYS: Record<string, readonly string[]> = {
	// --- Access requests -----------------------------------------------------
	// Written from two call sites with different payloads, and the freeze is per
	// action name, so a name reachable from both declares the union:
	// `src/lib/server/access/verify.ts` (auto-decision, can write pending,
	// approved and denied) and `src/routes/(admin)/admin/requests/[id=uuid]`
	// (staff decision, can write approved, denied and info_requested).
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
	'access_request.info_requested': [
		'domain',
		'grantId',
		'tiers',
		'groupIds',
		'termDays',
		'documentCount',
		'requirements'
	],

	// --- Grants, requesters, erasure ----------------------------------------
	// `access_grant.invited` is a staff-side grant with no request behind it, so
	// it carries the decision payload without `ruleId` or `grantId` — the grant
	// is the subject, not a field.
	//
	// `confirmedDenyRuleId` is the `deny` rule the operator invited past, present
	// only when they did. Deliberately the rule's id and nothing else: a boolean
	// would not say *whose* block was overridden, the pattern is already
	// recoverable from `access_rule.*`, and the rule's `note` is 500 characters of
	// free text this column refuses everywhere else.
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
	// The term started: `reason` is `agreements_accepted` or `no_agreement_needed`,
	// and `templateIds` the agreements accepted, by the ids the console links.
	'access_grant.activated': ['termDays', 'reason', 'templateIds'],
	// No keys at all: the address that asked is the whole payload, and it is
	// requester personal data, which §10 confines to ip/ua/actor_id — the three
	// columns erasure can clear.
	'requester.sign_in_requested': [],
	'requester.signed_in': [],
	'requester.signed_out': [],
	'requester.purged': ['eventsPseudonymized'],

	// --- Access rules --------------------------------------------------------
	// `note` is deliberately absent. It is 500 characters an operator can type
	// anything into — in practice a customer name or a deal detail — and it was
	// reaching a column that is published verbatim and can never be redacted.
	// `noteLength` keeps the audit fact ("a note of this size was set", 0 for
	// none) without putting free text into the published shape. `ruleSchema`
	// itself is unchanged: the note is still stored on `access_rule`, where it
	// can be edited and deleted.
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

	// --- Labels and CRM facts ------------------------------------------------
	'label.created': ['key', 'name'],
	// The key travels with the name: it is what the label is known by outside.
	'label.updated': ['key', 'name'],
	'label.deleted': [],
	'api.fact.asserted': ['pattern', 'label'],
	'api.fact.retracted': ['pattern', 'label'],
	'api.fact.deleted': ['pattern'],

	// --- Inbound API tokens --------------------------------------------------
	// Historic: #163 made each token an API client, and nothing writes these now.
	'api_token.created': ['name', 'capabilities', 'labelIds'],
	'api_token.revoked': [],

	// --- Service principals (S1b) --------------------------------------------
	// `previousScopes` is what the update replaced, so a narrowing reads from
	// the log alone. A credential's secret or key never appears: `credentialId`
	// names it. `reason` on a refused token is a closed word, never the value
	// the caller presented.
	'service_principal.created': ['name', 'scopes', 'labelIds'],
	'service_principal.updated': ['name', 'scopes', 'previousScopes', 'labelIds'],
	'service_principal.disabled': [],
	'service_principal.enabled': [],
	'service_principal.credential_added': ['credentialId', 'kind', 'expiresAt'],
	'service_principal.credential_revoked': ['credentialId'],
	'service_principal.token_issued': ['scopes'],
	'service_principal.token_revoked': [],
	'service_principal.access_token_refused': ['reason'],

	// --- The SCIM secret (src/lib/server/scim/secret.ts) ---------------------
	// The subject is the secret's row; nothing about the secret itself.
	'scim_secret.created': [],
	'scim_secret.revoked': [],

	// --- Agents' pending actions (src/lib/server/ops/pending.ts) -------------
	// `reason` is `rejected` (by a person), `revoked` (with the grant) or
	// `expired` (left for 24 hours); the operation's own event, when it runs,
	// carries `confirmedVia`, `confirmedBy` and `pendingActionId` itself.
	'pending_action.confirmed': ['operation', 'confirmedVia'],
	// Confirmed, and the operation refused or faulted. `error` is the refusal's
	// code (`conflict`, `invalid`, ...) or `fault`, never its detail.
	'pending_action.failed': ['operation', 'confirmedVia', 'error'],
	// --- Agents' grants (src/lib/server/oauth/grants.ts) ---------------------
	// The client's host and the resource, never a token. `reason` on a
	// revocation the server made itself: `code_reused`, `refresh_reused`,
	// `scim_inactive` for a sign-in refused as deactivated, `no_role` for one
	// refused for want of a group, `scim_deactivated` for a SCIM deactivation.
	// A grant's own client ending it is told by the actor's agent, not a reason.
	// `issuer` only on a grant an assertion created: the trusted issuer URL, not a person.
	'oauth_grant.created': ['clientHost', 'resource', 'issuer'],
	'oauth_grant.revoked': ['clientHost', 'resource', 'reason'],
	// A person clearing the block a revoked issuer grant left (Agents page).
	'oauth_grant.reallowed': ['clientHost', 'resource'],
	// Claude exchanging an identity assertion for an access token
	// (src/lib/server/oauth/enterprise.ts), once per token. The trusted issuer
	// URL, never the assertion, its email or its subject.
	'oauth_grant.assertion_exchanged': ['clientHost', 'issuer'],
	// A spent refresh token's one extra set inside the grace period
	// (src/lib/server/oauth/tokens.ts). The host only: which token is not
	// published, and nobody can say from here whether the client or a thief
	// presented it.
	'oauth_grant.refresh_reissued': ['clientHost'],
	// The consent page's Deny: no grant comes of it, so the client and the
	// resource are all there is to name.
	'oauth_grant.denied': ['clientHost', 'resource'],
	// The token endpoint (src/lib/server/oauth/tokens.ts). Never a code, a
	// token or a verifier; `reason` is one of that file's `REFUSAL_REASONS`.
	'oauth_grant.code_exchanged': ['clientHost'],
	'oauth_grant.code_exchange_refused': ['clientHost', 'reason'],
	'oauth_grant.token_refreshed': ['clientHost'],
	'oauth_grant.refresh_refused': ['clientHost', 'reason'],
	// An access token this server issued, refused at `/mcp` or `/api/v2`
	// (src/lib/server/oauth/tokens.ts `recordTokenRefusal`); the same keys.
	'oauth_grant.access_token_refused': ['clientHost', 'reason'],
	// An agent's call to an operation its person's role or the operation's
	// agent mode refuses (src/lib/server/mcp/server.ts).
	'mcp.call_refused': ['operation', 'clientHost'],
	// The same refusal through the REST API (src/lib/server/rest/handle.ts).
	'api_v2.call_refused': ['operation', 'clientHost', 'scope'],
	'pending_action.rejected': ['operation', 'reason'],

	// --- Access groups (schema: src/lib/server/access/groups.ts) -------------
	// A group is created from its names; the agreement is set in its editor.
	'access_group.created': ['slug', 'position'],
	'access_group.updated': ['slug', 'position', 'ndaTemplateId'],
	'access_group.translation.updated': ['locales'],
	'access_group.deleted': ['slug', 'documentCount'],
	// Documents added to and removed from the group in its own editor, by id.
	'access_group.members.updated': ['slug', 'added', 'removed'],
	// About the whole list: `ids` is every group in the order written.
	'access_group.reordered': ['ids'],

	// --- Documents -----------------------------------------------------------
	'document.created': ['name', 'slug', 'tier'],
	// `confirmedVia` when a person confirmed an agent's change of the tier of a
	// published document, or its publication (operations spec §Agent modes).
	'document.updated': [
		'name',
		'slug',
		'categoryId',
		'tier',
		'groupIds',
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'document.translation.updated': ['name', 'locales'],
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
	// `confirmedVia` when a person confirmed an agent's deletion from a published
	// document (operations spec §Agent modes).
	'document_file.deleted': ['documentId', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.reordered': ['name', 'ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// `documents.pin`: one event per document pinned or unpinned, and the
	// resulting list as a whole (operations spec §Agent modes for the keys).
	'document.pinned': ['slug', 'name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.unpinned': ['slug', 'name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'document.pins_set': ['pinned', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// The storage sweep's run: how many objects no row named, never which.
	'stored_object.deleted': ['objectCount'],
	'document_category.created': ['name', 'slug'],
	'document_category.updated': ['name'],
	'document_category.deleted': ['name'],
	// About the whole list, so no subject id and no name; `ids` is every one in
	// the order written, and `confirmedVia` is set when a person confirmed an
	// agent's order under review.
	'document_category.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	// --- FAQ answers ---------------------------------------------------------
	'answer_category.created': ['name', 'slug'],
	'answer_category.updated': ['name'],
	'answer_category.deleted': ['name'],
	// About the whole list, so no subject id and no name; `ids` is every one in
	// the order written, and `confirmedVia` is set when a person confirmed an
	// agent's order under review.
	'answer_category.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// `imported` when the answer came in through the import of a past
	// questionnaire rather than being written.
	'answer.created': ['name', 'slug', 'categoryId', 'tier', 'imported'],
	// `confirmedVia` when a person confirmed an agent's publish, withdrawal or
	// tier change of a published answer (operations spec §Agent modes).
	// `ownerStaffId` is a staff id, not requester data.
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
	// Review and auto-send approval: who and when are the row's own columns and
	// the event's actor; `confirmedVia` when a person confirmed an agent's.
	'answer.reviewed': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'answer.auto_send_approved': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'answer.auto_send_revoked': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// Variants, references and framework mappings: the question text and the
	// targets are the rows' own; the event says which answer, in which locale,
	// and how many.
	'answer.variant_added': ['name', 'locale'],
	'answer.variant_deleted': ['name', 'locale'],
	'answer.references_set': ['name', 'count'],
	'answer.framework_refs_set': ['name', 'count'],
	'answer.translation.updated': ['name', 'locales'],
	'answer.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// About a category's list: the subject is the category, `name` its name,
	// `ids` its answers in the order written, and `confirmedVia` set when a
	// person confirmed an agent's order under review.
	'answer.reordered': ['name', 'ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	// --- Certifications ------------------------------------------------------
	'certification.created': ['name', 'slug', 'framework'],
	// `confirmedVia` when a person confirmed an agent's change of the published
	// flag (operations spec §Agent modes).
	'certification.updated': [
		'name',
		'slug',
		'framework',
		'issuer',
		'published',
		'certificateDocumentId',
		'validFrom',
		'validUntil',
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
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'certification.translation.updated': ['name', 'locales'],
	'certification.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// About the whole list, so no subject id and no name; `ids` is every
	// certification in the order written, and `confirmedVia` is set when a
	// person confirmed an agent's order under review.
	'certification.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	// --- Posture statements --------------------------------------------------
	'posture.created': ['name', 'slug'],
	// `confirmedVia` when a person confirmed an agent's change of the published
	// flag (operations spec §Agent modes).
	// `reason` only on the migration that withdrew the statements past the
	// home page's sixth place (drizzle/0056), written by the system.
	'posture.updated': [
		'name',
		'slug',
		'status',
		'linkKind',
		'linkDocumentId',
		'linkSection',
		'linkUrl',
		'published',
		'reason',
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
	'posture.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// About the home page's list, so no subject id and no name: `shown` is the
	// statements on it in order, `hidden` every other one; the statements a
	// reorder publishes or withdraws each get their own event as well.
	'posture.reordered': ['shown', 'hidden', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	// --- Controls ------------------------------------------------------------
	// `evidence` is a set of document ids the editor's `meta` override replaces
	// with `evidenceCount`: ids are references, not control metadata.
	'control.created': ['name', 'slug'],
	// `confirmedVia` when a person confirmed an agent's change of the published
	// flag (operations spec §Agent modes).
	'control.updated': [
		'name',
		'slug',
		'groupId',
		'status',
		'published',
		'evidenceIds',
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
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'control.translation.updated': ['name', 'locales'],
	'control.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'control_group.created': ['name', 'slug'],
	'control_group.updated': ['name'],
	// The subject is the group; `ids` is its controls in the order written, and
	// `confirmedVia` is set when a person confirmed an agent's order under review.
	'control.reordered': ['name', 'ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'control_group.deleted': ['name'],
	// About the whole list, so no subject id and no name; `ids` is every one in
	// the order written, and `confirmedVia` is set when a person confirmed an
	// agent's order under review.
	'control_group.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	// --- Subprocessors -------------------------------------------------------
	'subprocessor.created': ['name', 'slug', 'country', 'domain'],
	// `confirmedVia` when a person confirmed an agent's change of the published
	// flag (operations spec §Agent modes).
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
		'confirmedVia',
		'confirmedBy',
		'pendingActionId'
	],
	'subprocessor.translation.updated': ['name', 'locales'],
	'subprocessor.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// About the whole list, so no subject id and no name; `ids` is every
	// subprocessor in the order written, and `confirmedVia` is set when a
	// person confirmed an agent's order under review.
	'subprocessor.reordered': ['ids', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	// The logo's digest and the type read from its bytes, never its storage
	// key; `source` says whether a person uploaded it or the console fetched it.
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

	// --- Update posts --------------------------------------------------------
	// The subject type is `update_post` while the action reads `update.*`.
	// `confirmedVia` when a person confirmed an agent's change of the
	// publication date, or its deletion of a dated post (operations spec
	// §Agent modes).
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
	'update.deleted': ['name', 'confirmedVia', 'confirmedBy', 'pendingActionId'],

	// --- NDA templates (schema: src/lib/server/nda/templates.ts) -------------
	// `confirmedVia` when a person confirmed an agent's change of the text of a
	// published version, or its publishing or retiring of one (operations spec
	// §Agent modes).
	'nda_template.created': ['name', 'slug'],
	'nda_template.updated': ['name', 'slug'],
	'nda_template.translation.updated': ['name', 'locales'],
	'nda_template_version.created': ['version', 'copiedFrom'],
	'nda_template_version.updated': ['locales', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'nda_template_version.published': ['confirmedVia', 'confirmedBy', 'pendingActionId'],
	'nda_template_version.retired': ['version', 'confirmedVia', 'confirmedBy', 'pendingActionId'],
	'nda_acceptance.recorded': ['templateId', 'versionId'],
	'nda_record.downloaded': ['slug', 'version'],

	// --- Access reports --------------------------------------------------------
	// The one document this product hands someone outside it (spec §4.1).
	// `subjectId` is the company domain, not a person, so counts are all `meta`
	// carries: a requester count is company data, and the report's own prose is
	// not duplicated into a column that can never be corrected afterwards.
	'access_report.generated': ['requesterCount', 'grantCount', 'acceptanceCount', 'downloadCount'],
	// The CSV export leaves the box as a portable file too, same trigger as
	// `access_report.generated` above, and the same discipline: the filter that
	// produced it and how many rows it held, never the rows themselves — the
	// export's own `ip`/`ua`/`actor_id` columns are exactly the requester
	// personal data this file's module comment says `meta` must never carry.
	'audit_export.generated': ['filterAction', 'filterActorType', 'from', 'to', 'rowCount'],
	// The queue's CSV export, and the same discipline as the audit export above:
	// the filter that produced the file and how many rows it held, never the
	// rows. Every row carries a requester's address and name, which is the
	// personal data §10 confines to ip/ua/actor_id — the three columns erasure
	// can clear.
	'request_export.generated': ['segment', 'rowCount'],

	// --- Settings ------------------------------------------------------------
	'settings.access.updated': [
		'grantDefaultDays',
		'defaultTemplateId',
		'acceptanceScope',
		'acceptanceDueDays'
	],
	'settings.access.response_time_set': ['responseTimeDays'],
	'settings.access.personal_email_notice_set': ['refusesPersonalEmail'],
	'settings.agents.review_set': ['review'],
	'settings.branding.updated': ['changed', 'logoReplaced'],

	// --- Event endpoints (egress) -------------------------------------------
	// `meta` never carries the URL: a Teams Workflows URL holds its shared
	// secret in the query string, and this table cannot be deleted from
	// (audit sink spec §9). `event_endpoint.updated` is one action written by
	// three operations — edit, enable/disable, secret rotation — so it declares
	// the union of the three.
	'event_endpoint.created': ['name', 'format', 'patterns'],
	'event_endpoint.updated': [
		'name',
		'format',
		'patterns',
		'enabled',
		'reason',
		'skippedBacklog',
		'secretVersion'
	],
	'event_endpoint.deleted': ['name', 'format'],
	'event_endpoint.disabled': ['name', 'format', 'reason', 'lastStatusCode'],

	// --- Subscriptions -------------------------------------------------------
	'subscription.requested': ['topicCount'],
	'subscription.confirmed': [],
	'subscription.topics_changed': ['topicCount', 'locale'],
	'subscription.unsubscribed': [],

	// --- Staff authentication ------------------------------------------------
	// `oidcSub`, `email` and `groups` are the staff member's, on a login that
	// was refused before any `staff_user` row existed. Deliberate and permanent
	// *in the ledger*; see `src/routes/auth/sso/callback/+server.ts`. They are in
	// `WITHHELD_META_KEYS`, so no consumer of the read API or of event egress
	// ever sees them. Same for `errorDescription`.
	'staff.login_failed': ['reason', 'error', 'errorDescription', 'hasSub', 'hasEmail'],
	'staff.login.denied': ['oidcSub', 'email', 'groups', 'reason', 'role'],
	'staff.login.succeeded': ['role'],
	'staff.logout': [],

	// --- Staff deprovisioning (SCIM) -----------------------------------------
	// The actor is the SCIM token and the subject the staff_user row; `reason`
	// says which SCIM operation it was. No identity in `meta`: the subject id
	// already names the row, and the sign-in name stays out of a published key.
	'staff.disabled': ['reason'],
	'staff.enabled': ['reason']
};

/**
 * Keys that are **written to the ledger and never published to a consumer**.
 *
 * `META_KEYS` above answers "what may be written". This answers "what is never
 * published", and the two live in one file because they are one decision: a
 * withheld key that no action declares, or a key renamed on one side only, is a
 * withhold that silently stops working. `tests/unit/audit-meta-keys.test.ts`
 * fails when they disagree — every action named here must be an action
 * `META_KEYS` declares, and every key named here must be one that action
 * declares (and therefore, via check D, one some call site really emits).
 *
 * ## Which surfaces this binds
 *
 * There are four readers of `audit_event`, and they are not equivalent:
 *
 * - **`activity:read`** (`src/lib/server/api/activity.ts`) — a scoped token,
 *   often a third party's automation. Withheld, in the SQL projection, so the
 *   values never leave Postgres (spec §7.2's construction, not a serializer).
 * - **Event egress** (`src/lib/server/egress/enrich.ts`) — enriched events
 *   POSTed to an operator-configured endpoint, which may be a third-party chat
 *   or automation service, and whose fallback path carries `meta` verbatim.
 *   Withheld, at the one seam every event model passes through.
 * - **The audit sink** (`src/lib/server/auditsink/**`) — the operator's own
 *   compliance record, shipped verbatim and digest-attested to their own
 *   S3/WORM bucket, syslog or OTLP endpoint. **Not withheld.** It is not a
 *   consumer; it is the ledger in another location, and a sink that omits what
 *   the ledger holds is not the record it claims to be.
 * - **The admin audit page** — staff, behind the `locals.staff` guard. **Not
 *   withheld**: the incident responder investigating a refused-login burst is
 *   exactly who these fields were kept for.
 *
 * ## Why withhold rather than stop writing
 *
 * `staff.login.denied` names the IdP subject, address and groups of a login
 * that was refused before any `staff_user` row existed, and `staff.login_failed`
 * carries the IdP's own `error_description` — unbounded free text, which several
 * IdPs fill with the attempted account identifier. An access review needs all
 * of it, and `actor_id` cannot supply it because there is no row to point at.
 * What was never intended is an integration token enumerating the staff
 * directory and every mistyped address, which is what §7.3's "every action is
 * exposed" plus a verbatim `meta` amounts to. So the write stands and the
 * publication stops (spec §7.2, §12.4).
 *
 * A key here is withheld for **that action name only**, the way declaration is
 * per action: `email` on a requester event would be an erasure-path violation
 * to be fixed at the call site, not a key to add here.
 */
export const WITHHELD_META_KEYS: Record<string, readonly string[]> = {
	'staff.login.denied': ['oidcSub', 'email', 'groups'],
	'staff.login_failed': ['errorDescription']
};

/**
 * Drops the keys `action` never publishes. For a consumer that receives `meta`
 * as an object; `activity:read` does the same removal in SQL, because it reads
 * the column as text on purpose (spec §4.1) and parsing it to filter would be
 * the precision loss that projection exists to prevent.
 *
 * Returns the input untouched when the action withholds nothing, so the common
 * case allocates nothing.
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

/**
 * Written by the freeze itself, so it is legal on every action: the *names* of
 * the keys a write had to drop. Never a value — a name is a code identifier,
 * which is why recording it cannot itself publish anything.
 */
export const DROPPED_KEYS_META_KEY = 'metaKeysDropped';

/** Thrown outside production when a call site hands `meta` an undeclared key. */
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
	/** What may actually be written. `null` when the caller sent no `meta`. */
	meta: Record<string, unknown> | null;
	/** Names of keys the caller sent that the action does not declare. */
	dropped: string[];
}

/**
 * Reduces a caller's `meta` to the keys its action declares.
 *
 * **An undeclared key is dropped, not refused.** The two alternatives are both
 * worse. Rejecting the write turns a mislabelled key into a failed operator
 * action — a decision the approver already made, an upload already stored —
 * against a ledger that cannot be corrected afterwards, so the cure is worse
 * than the exposure. Dropping it *silently* hides exactly the exposure this
 * exists to surface. So it is dropped, the drop is recorded in the row itself
 * under `metaKeysDropped` (names only, so an auditor can find every event that
 * lost a field, forever), and `reportUndeclaredMetaKeys` makes it fatal
 * everywhere but a production container.
 *
 * **An action name this file has never seen passes `meta` through untouched.**
 * That is not a hole in the freeze, it is where the two halves of the guard
 * divide: an unknown name is a shape nobody has frozen yet, and
 * `tests/unit/audit-meta-keys.test.ts` is what refuses to let one reach `main`
 * — every action name any `recordEvent` call site in `src/` can write must
 * appear in `META_KEYS` or that test fails. Dropping `meta` for unknown actions
 * instead would buy nothing the static guard does not already buy, and would
 * break `recordEvent` as a test fixture: the integration suite writes synthetic
 * action names to exercise the append-only triggers and the egress cursor.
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

/**
 * Makes a dropped key loud. Always logged; fatal unless this is the shipped
 * production container, which is the only deployment that must keep an
 * operator's action succeeding despite a declaration bug (the Dockerfile pins
 * `NODE_ENV=production`, so running from source gets the strict behaviour —
 * which is the right default for anyone who might be adding a key).
 */
export function reportUndeclaredMetaKeys(action: string, dropped: readonly string[]): void {
	const error = new MetaKeyNotDeclared(action, dropped);
	console.error(error.message);
	if (process.env.NODE_ENV !== 'production') throw error;
}
