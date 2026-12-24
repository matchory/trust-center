import { z } from 'zod';
import { coversPublicSuffix } from '#lib/server/access/public-suffix.ts';
import { MAX_DOMAIN_LENGTH, RULE_PATTERN } from '#lib/server/access/rules.ts';
import { assertFacts, LabelNotPermitted, readFacts, UnknownLabel } from '#lib/server/rest/facts.ts';
import { clientEndpoint } from '#lib/server/rest/client-endpoint.ts';
import { routeProblem } from '#lib/server/rest/problem.ts';
import { json, problemResponse } from '#lib/server/rest/respond.ts';
import type { RequestHandler } from './$types';

// In the body, not the path: a `*.` pattern would need percent-encoding, and a mistake would read
// as a 404.
const assertSchema = z.object({
	// `RULE_PATTERN` does not bound the size, and `candidatePatterns` relies on this maximum.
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

		// An empty set still passes: it retracts what was reported before the suffix was listed.
		if (parsed.data.labels.length > 0 && coversPublicSuffix(parsed.data.pattern)) {
			return invalid(`pattern covers a public suffix: ${parsed.data.pattern.slice(2)}`);
		}

		try {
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
			if (cause instanceof UnknownLabel) return invalid(`unknown label: ${cause.key}`);
			if (cause instanceof LabelNotPermitted) return invalid(`label not permitted: ${cause.key}`);
			throw cause;
		}
	});

export const GET: RequestHandler = (event) =>
	clientEndpoint(event, 'facts:write', async (db) => {
		const pattern = event.url.searchParams.get('pattern')?.trim().toLowerCase() ?? '';
		if (!RULE_PATTERN.test(pattern)) return invalid('invalid pattern');

		return json(await readFacts(db, pattern), 200);
	});
