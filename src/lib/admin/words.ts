import type { DocumentStatus } from '#lib/content-types.ts';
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
