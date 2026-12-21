import { and, eq, inArray } from 'drizzle-orm';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { publishedDocument } from '../content/documents';
import { accessRequest, accessRequestDocument, document, documentTranslation } from '../db/schema';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import { enqueueEmail } from '../mail/queue';
import { allInScope, honouredTiers, PHASE_TIERS, setRequestTiers } from './scope';
import type { Db } from '../db';

/** A submission the server will not accept. Never surfaced to the submitter. */
export class RequestRejected extends Error {}

export interface RequestableDocument {
	id: string;
	slug: string;
	title: string;
	/**
	 * §9.1: the form says so before somebody asks, rather than letting the first
	 * news of it be an approval mail that opens nothing.
	 */
	requiresAgreement: boolean;
}

/**
 * The only documents a prospect may put in a scope: published, and at a tier
 * this phase honours. A public document needs no request.
 */
export async function requestableDocuments(db: Db, locale: string): Promise<RequestableDocument[]> {
	const rows = await db
		.select({
			id: document.id,
			slug: document.slug,
			title: documentTranslation.title,
			tier: document.tier
		})
		.from(document)
		.leftJoin(
			documentTranslation,
			and(eq(documentTranslation.documentId, document.id), eq(documentTranslation.locale, locale))
		)
		.where(and(inArray(document.tier, [...PHASE_TIERS]), publishedDocument()))
		.orderBy(document.position);

	// A document with no translation in this locale still has to be selectable,
	// so the slug stands in — the same fallback the portal already uses.
	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		title: row.title ?? row.slug,
		// The tier, not a resolved proposal: a group carrying an agreement gates
		// its documents too, but saying so here would need the whole proposal per
		// row on a public, uncached page. The tier is the part that is always
		// true, and the approval mail carries the rest.
		requiresAgreement: row.tier === 'nda'
	}));
}

export interface SubmitRequestInput {
	email: string;
	name: string;
	company: string;
	justification: string | null;
	documentIds: readonly string[];
	/** Blanket tiers: "everything at this tier". Beside the explicit documents,
	 *  never implying them. */
	tiers: readonly string[];
	/** Recorded on the requester at verification; every mail renders in it. */
	locale: string;
	origin: Origin;
}

/**
 * Creates the unverified request, its scope and its magic link, queues the
 * verification mail and records the submission, in one transaction: a request
 * whose mail was never queued is one nobody can verify, and the submitter's
 * retry would be counted against them. Nothing observable differs between a
 * first-time and a repeat submission — spec §9.1 requires the response to be
 * byte-identical whether or not the email is known.
 *
 * The raw token is returned for the suites that follow the link; the route has
 * no use for it, since the mail carries it.
 */
export async function submitRequest(
	db: Db,
	input: SubmitRequestInput
): Promise<{ requestId: string; magicLinkToken: string }> {
	const tiers = honouredTiers(input.tiers);
	const documentIds = [...new Set(input.documentIds)];

	// An empty scope is a submission that asks for nothing. A posted `nda` tier
	// reduces to nothing here, which is the same refusal Phase 2 gave a posted
	// NDA-tier document id.
	if (tiers.length === 0 && documentIds.length === 0) {
		throw new RequestRejected('empty scope: name at least one document or tier');
	}

	const config = getConfig();
	const email = input.email.trim().toLowerCase();

	return db.transaction(async (tx) => {
		if (!(await allInScope(tx, documentIds))) {
			throw new RequestRejected('not requestable: one or more documents are out of scope');
		}

		const [row] = await tx
			.insert(accessRequest)
			.values({
				status: 'unverified',
				justification: input.justification,
				source: 'portal',
				submittedEmail: email,
				submittedName: input.name.trim(),
				submittedCompany: input.company.trim()
			})
			.returning({ id: accessRequest.id });

		if (!row) throw new Error('failed to create access request');

		await setRequestTiers(tx, row.id, tiers);

		if (documentIds.length > 0) {
			await tx
				.insert(accessRequestDocument)
				.values(documentIds.map((documentId) => ({ requestId: row.id, documentId })));
		}

		const { token } = await issueMagicLink(tx, {
			purpose: 'verify_request',
			requestId: row.id,
			ttlMinutes: config.magicLinkTtlMinutes
		});

		await enqueueEmail(tx, {
			to: email,
			template: 'verify_request',
			locale: input.locale,
			payload: { url: magicLinkUrl(token, input.locale) }
		});

		await recordEvent(tx, {
			// Not `requester`: nobody has proven they control that address yet.
			actor: { type: 'system', id: null },
			action: 'access_request.submitted',
			subjectType: 'access_request',
			subjectId: row.id,
			...input.origin,
			// No email, name, or company: spec §10 confines requester personal
			// data to ip, ua, and actor_id. The row itself holds the submission.
			meta: { documentCount: documentIds.length, tiers }
		});

		return { requestId: row.id, magicLinkToken: token };
	});
}
