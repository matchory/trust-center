import { z } from 'zod';
import { MAX_DOMAIN_LENGTH, RULE_PATTERN } from '#lib/server/access/rules.ts';
import { assertFacts, LabelNotPermitted, readFacts, UnknownLabel } from '#lib/server/rest/facts.ts';
import { clientEndpoint } from '#lib/server/rest/client-endpoint.ts';
import { routeProblem } from '#lib/server/rest/problem.ts';
import { json, problemResponse } from '#lib/server/rest/respond.ts';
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
	// but not the size: without this a client could write megabyte patterns into
	// `domain_label`, which the console's facts page lists whole and the
	// pattern index has to carry. `candidatePatterns` rests on the same bound:
	// it looks up nothing for a longer domain because nothing longer is stored.
	pattern: z.string().trim().toLowerCase().max(MAX_DOMAIN_LENGTH).regex(RULE_PATTERN),
	labels: z.array(z.string().trim().toLowerCase()).max(50)
});

const invalid = (detail: string) => problemResponse(routeProblem('invalid', detail));

export const PUT: RequestHandler = (event) =>
	clientEndpoint(event, 'facts:write', async (db, client) => {
		const body = await event.request.json().catch(() => undefined);
		if (body === undefined) return problemResponse(routeProblem('malformed-body'));
		const parsed = assertSchema.safeParse(body);
		if (!parsed.success) return invalid('invalid body');

		try {
			// The full resulting set, including labels this client does not control
			// (spec §5.3), so a caller can see what it did not change.
			return json(
				await assertFacts(db, {
					principalId: client.principalId,
					credentialId: client.credentialId,
					pattern: parsed.data.pattern,
					labelKeys: parsed.data.labels
				}),
				200
			);
		} catch (cause) {
			// Both name the key, because a caller that cannot tell which label was
			// refused cannot fix its configuration.
			if (cause instanceof UnknownLabel) return invalid(`unknown label: ${cause.key}`);
			if (cause instanceof LabelNotPermitted) return invalid(`label not permitted: ${cause.key}`);
			throw cause;
		}
	});

/**
 * Behind `facts:write` because there is no `facts:read`: a reader of facts is
 * the same integration that writes them.
 */
export const GET: RequestHandler = (event) =>
	clientEndpoint(event, 'facts:write', async (db) => {
		const pattern = event.url.searchParams.get('pattern')?.trim().toLowerCase() ?? '';
		if (!RULE_PATTERN.test(pattern)) return invalid('invalid pattern');

		return json(await readFacts(db, pattern), 200);
	});
