import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every key any `recordEvent` call site may publish in `meta`.
 *
 * `meta` is a published shape (inbound API spec §12.4): `activity:read` serves
 * it verbatim, so a key added anywhere in the tree becomes part of the public
 * interface the moment it is written. This list is the approval. Adding a key
 * is two lines — the call site and this array — and that is the point.
 *
 * A key here must carry no personal data. The audit log's invariant is that
 * requester personal data appears only in `ip`, `ua` and `actor_id`; a domain
 * or a pattern is company data and is allowed. `oidcSub` is the one entry that
 * looks like it should be an exception and is not: it names a *staff* member's
 * IdP identity on a failed-login event that has no requester at all, and spec
 * §10 confines the restriction to requester data — see the long comment at its
 * call site in `src/routes/auth/callback/+server.ts`.
 */
const APPROVED = [
	'acceptanceDueDays',
	'acceptanceScope',
	'action',
	'blockedBy',
	'capabilities',
	'category',
	'country',
	'defaultTemplateId',
	'documentCount',
	'documentId',
	'domain',
	'eventsPseudonymized',
	'filename',
	'files',
	'format',
	'framework',
	'grantDefaultDays',
	'grantId',
	'key',
	'kind',
	'label',
	'labelFiltered',
	'labelIds',
	'lastStatusCode',
	'locale',
	'locales',
	'logoReplaced',
	'name',
	'note',
	'oidcSub',
	'pattern',
	'priority',
	'reason',
	'requiredLabelId',
	'requirements',
	'ruleId',
	'sha256',
	'slug',
	'status',
	'templateId',
	'tier',
	'tiers',
	'topicCount',
	'version',
	'watermarked'
];

/**
 * A spread inside a `meta: { … }` literal, keyed by the file that writes it,
 * naming the schema (or, for `auth/callback`, the ad hoc parameter) whose
 * fields it publishes — read and checked for personal data by hand, the same
 * as any entry in `APPROVED`, because the regex below cannot see through it.
 *
 * Controller ruling on this task: the brief's scanner reads identifier-colon
 * pairs inside a `meta:` literal, which is blind to a spread of a bare
 * reference — `meta: { ...parsed.data }` contributes no colons of its own, so
 * a key added to the spread schema (`requiredLabelId`, added to `ruleSchema`
 * in Task 11) would become part of the public interface with nothing here
 * even noticing. A spread the scanner cannot resolve must fail loudly rather
 * than silently publish nothing, so `hasUnresolvedSpread` below flags it and
 * this is the allow-list: adding an entry is the deliberate two-line change a
 * new spread earns, exactly as a new key earns a line in `APPROVED`.
 *
 * Not every spread needs an entry — only one the regex cannot already resolve.
 * `access_request.pending`'s `...(blockedBy ? { blockedBy: 'requirement' } : {})`
 * in `verify.ts` spreads an inline object literal, so the regex finds
 * `blockedBy` inside it exactly as it would outside a spread; that shape is
 * unaffected by this list and stays covered by `APPROVED` alone.
 */
const APPROVED_SPREADS: Record<string, string> = {
	'src/routes/(admin)/admin/rules/new/+page.server.ts':
		'ruleSchema (pattern, action, tiers, priority, requiredLabelId, note) — access_rule.created; operator policy, not requester data.',
	'src/routes/(admin)/admin/groups/+page.server.ts':
		'groupSchema (slug, position, ndaTemplateId) — access_group.created; operator configuration.',
	'src/routes/(admin)/admin/agreements/new/+page.server.ts':
		'templateSchema (slug) — nda_template.created; operator configuration.',
	'src/routes/auth/callback/+server.ts':
		"recordFailure's ad hoc `extra` param (idp error code/description, missing-claim flags) — " +
		'staff.login_failed has no requester at all, so there is nothing of theirs to leak.'
};

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return path.endsWith('.ts') || path.endsWith('.svelte') ? [path] : [];
	});
}

/**
 * The raw text of every `meta: { … }` object literal in a file, brace-matched
 * rather than regexed line by line: the literals here span lines and carry
 * conditional spreads (`...(blockedBy ? { blockedBy: … } : {})`), and a key
 * hidden inside a ternary is published exactly like any other.
 */
function metaBlocks(source: string): string[] {
	const blocks: string[] = [];

	for (
		let index = source.indexOf('meta: {');
		index !== -1;
		index = source.indexOf('meta: {', index + 1)
	) {
		let depth = 0;
		let end = index + 'meta: '.length;

		for (; end < source.length; end++) {
			if (source[end] === '{') depth++;
			else if (source[end] === '}' && --depth === 0) break;
		}

		blocks.push(source.slice(index, end + 1));
	}

	return blocks;
}

/** Every identifier used as an object key inside one `meta: { … }` block. */
function metaKeys(block: string): string[] {
	const keys: string[] = [];

	for (const match of block.matchAll(/\b([a-zA-Z_][A-Za-z0-9_]*)\s*:/g)) {
		if (match[1] !== 'meta') keys.push(match[1]!);
	}

	return keys;
}

/**
 * A spread of a bare reference (`...parsed.data`, `...extra`) rather than of
 * an inline object literal (`...(cond ? { key: val } : {})`). The former hides
 * its keys in a schema or a caller far from this line; the latter's keys are
 * literal text the regex above already finds, spread or not. Distinguished by
 * what follows the `...`: an identifier character means a bare reference, `{`
 * or `(` means an inline literal (bare, or wrapped in a ternary).
 */
function hasUnresolvedSpread(block: string): boolean {
	return /\.\.\.\s*[A-Za-z_$]/.test(block);
}

describe('audit meta keys are an approved, published set', () => {
	it('publishes no key, and no unresolved spread, that is not approved', () => {
		const found = new Set<string>();
		const unapprovedSpreads: string[] = [];

		for (const file of sourceFiles('src')) {
			const source = readFileSync(file, 'utf8');
			if (!source.includes('recordEvent')) continue;

			for (const block of metaBlocks(source)) {
				for (const key of metaKeys(block)) found.add(key);

				if (hasUnresolvedSpread(block) && !(file in APPROVED_SPREADS)) {
					unapprovedSpreads.push(file);
				}
			}
		}

		// A scan that finds nothing is a broken scan, not a clean tree.
		expect(found.size).toBeGreaterThan(0);
		expect(unapprovedSpreads).toEqual([]);
		expect([...found].filter((key) => !APPROVED.includes(key))).toEqual([]);
	});
});
