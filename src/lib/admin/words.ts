import type { AccessRequestStatus } from '#lib/access-types.ts';
import type { ControlStatus, DocumentStatus } from '#lib/content-types.ts';
import type { AuditActor } from '#lib/server/audit/index.ts';
import { m } from '#lib/paraglide/messages.js';

/*
 * The console's counterpart to `portal/words.ts`: a document's status read as
 * a word, never as the database value (`published` was once on every document
 * page, in English, whatever the locale). Functions, so each call resolves in
 * the request's locale.
 */
const STATUS: Record<DocumentStatus, () => string> = {
	draft: m.admin_document_status_draft,
	published: m.admin_document_status_published,
	archived: m.admin_document_status_archived
};

export function documentStatusLabel(status: DocumentStatus): string {
	return STATUS[status]();
}

/** Who acted, as the audit log's filter and column name them. */
const ACTOR: Record<AuditActor['type'], () => string> = {
	staff: m.admin_audit_actor_type_staff,
	'staff-unresolved': m.admin_audit_actor_type_staff_unresolved,
	requester: m.admin_audit_actor_type_requester,
	subscriber: m.admin_audit_actor_type_subscriber,
	system: m.admin_audit_actor_type_system,
	'api-token': m.admin_audit_actor_type_api_token
};

/**
 * Takes a plain string because the log's rows carry the column's text type. A
 * value outside the union cannot be written (`recordEvent` takes an
 * `AuditActor`), so the fallback is for rows older than a renamed type.
 */
export function actorTypeLabel(type: string): string {
	return type in ACTOR ? ACTOR[type as AuditActor['type']]() : type;
}

/**
 * A control's status on the console. The portal's words cover the statuses it
 * shows; the console also edits `not_applicable`, which the portal hides.
 */
const CONTROL: Record<ControlStatus, () => string> = {
	implemented: m.portal_word_control_implemented,
	in_progress: m.portal_word_control_in_progress,
	planned: m.portal_word_control_planned,
	not_applicable: m.admin_control_status_not_applicable
};

export function controlStatusWord(status: ControlStatus): string {
	return CONTROL[status]();
}

const REQUEST: Record<AccessRequestStatus, () => string> = {
	unverified: m.admin_request_state_unverified,
	pending: m.admin_request_status_pending,
	info_requested: m.admin_request_status_info_requested,
	approved: m.admin_request_status_approved,
	denied: m.admin_request_status_denied
};

/** A plain string in, as `actorTypeLabel`: the requester page's rows carry the column's text type. */
export function requestStatusLabel(status: string): string {
	return status in REQUEST ? REQUEST[status as AccessRequestStatus]() : status;
}
