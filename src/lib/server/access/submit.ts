import { and, eq, inArray } from 'drizzle-orm';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { publishedDocument } from '../content/documents';
import { accessRequest, accessRequestDocument, document, documentTranslation } from '../db/schema';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import { enqueueEmail } from '../mail/queue';
import { allInScope, honouredTiers, PHASE_TIERS, setRequestTiers } from './scope';
import type { ScopeTier } from '#lib/access-types.ts';
import type { Db } from '../db';

export class RequestRejected extends Error {}

export interface RequestableDocument {
	id: string;
	slug: string;
	title: string;
	tier: ScopeTier;
}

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

	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		title: row.title ?? row.slug,
		tier: row.tier as ScopeTier
	}));
}

export interface SubmitRequestInput {
	email: string;
	name: string;
	company: string;
	justification: string | null;
	documentIds: readonly string[];
	tiers: readonly string[];
	locale: string;
	origin: Origin;
}

/** The response must not reveal whether the address is known. The token is returned for tests. */
export async function submitRequest(
	db: Db,
	input: SubmitRequestInput
): Promise<{ requestId: string; magicLinkToken: string }> {
	const tiers = honouredTiers(input.tiers);
	const documentIds = [...new Set(input.documentIds)];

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
			payload: {
				url: magicLinkUrl(config.baseUrl, input.locale, { token, purpose: 'verify_request' }),
				linkTtlMinutes: config.magicLinkTtlMinutes
			}
		});

		await recordEvent(tx, {
			// Not `requester`: nobody has proven they control that address yet.
			actor: { type: 'system', id: null },
			action: 'access_request.submitted',
			subjectType: 'access_request',
			subjectId: row.id,
			...input.origin,
			meta: { documentCount: documentIds.length, tiers }
		});

		return { requestId: row.id, magicLinkToken: token };
	});
}
