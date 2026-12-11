import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { MAX_DOMAIN_LENGTH, RULE_PATTERN } from '#lib/server/access/rules.ts';
import { API_HEADERS, requireToken } from '#lib/server/api/guard.ts';
import { assertFacts, LabelNotPermitted, readFacts, UnknownLabel } from '#lib/server/api/facts.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

/**
 * The pattern travels in the body, not a path segment (spec §5.2): a pattern
 * contains `*.`, and a path segment carrying it has to be percent-encoded by
 * every caller — in a place where getting it wrong yields a 404 that reads like
 * "no such domain" rather than "you encoded the wildcard wrong".
 *
 * `RULE_PATTERN` and not a looser shape: a fact whose pattern no rule could
 * ever be written against is a fact that can decide nothing (spec §5.1).
 */
const assertSchema = z.object({
	// 253 is a DNS name's maximum length, and `RULE_PATTERN` bounds the shape
	// but not the size: without this a token could write megabyte patterns into
	// `domain_label`, which the console's facts page lists whole and the
	// pattern index has to carry. `candidatePatterns` rests on the same bound:
	// it looks up nothing for a longer domain because nothing longer is stored.
	pattern: z.string().trim().toLowerCase().max(MAX_DOMAIN_LENGTH).regex(RULE_PATTERN),
	labels: z.array(z.string().trim().toLowerCase()).max(50)
});

export const PUT: RequestHandler = async (event) => {
	const token = await requireToken(event, 'facts:write');

	const body = await event.request.json().catch(() => null);
	const parsed = assertSchema.safeParse(body);
	if (!parsed.success) error(400, 'invalid body');

	const db = getDb();

	try {
		const result = await assertFacts(db, {
			tokenId: token.id,
			pattern: parsed.data.pattern,
			labelKeys: parsed.data.labels
		});

		// The full resulting set, including labels this token does not control
		// (spec §5.3), so a caller can see what it did not change.
		return Response.json(result, { headers: API_HEADERS });
	} catch (cause) {
		// 422 and not 400: the body is well-formed and the request is
		// understood — it names a label that does not exist, or one this
		// credential may not assert. Both name the key, because a caller that
		// cannot tell which label was refused cannot fix its configuration.
		if (cause instanceof UnknownLabel) error(422, `unknown label: ${cause.key}`);
		if (cause instanceof LabelNotPermitted) error(422, `label not permitted: ${cause.key}`);
		throw cause;
	}
};

/**
 * Guarded by `facts:write` because there is no `facts:read`: the capability set
 * is closed at two (spec §3.4) and a reader of facts is the same integration
 * that writes them. A third capability would be a published interface change
 * for one route.
 */
export const GET: RequestHandler = async (event) => {
	await requireToken(event, 'facts:write');

	const pattern = event.url.searchParams.get('pattern')?.trim().toLowerCase() ?? '';
	if (!RULE_PATTERN.test(pattern)) error(400, 'invalid pattern');

	return Response.json(await readFacts(getDb(), pattern), { headers: API_HEADERS });
};
