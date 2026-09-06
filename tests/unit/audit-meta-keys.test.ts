import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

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
 * or a pattern is company data and is allowed. A key that carries *staff*
 * personal data is a real, narrower exception (spec §10 restricts only
 * *requester* data) and does not belong in this flat list — see
 * `APPROVED_PERSONAL_DATA` below, which names those individually rather than
 * folding them in anonymously.
 */
const APPROVED = [
	'acceptanceDueDays',
	'acceptanceScope',
	'action',
	'blockedBy',
	'capabilities',
	'category',
	'changed',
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
	'groupIds',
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
	'pattern',
	'priority',
	'reason',
	'requiredLabelId',
	'requirements',
	'role',
	'ruleId',
	'sha256',
	'slug',
	'status',
	'templateId',
	'termDays',
	'tier',
	'tiers',
	'topicCount',
	'version',
	'versionId',
	'watermarked'
];

/**
 * Keys that DO carry personal data and are approved anyway, keyed by **file
 * and key** rather than by key name alone (fix round 2): a global key-name
 * lookup approves the name everywhere, not just at the call site it was
 * reviewed for — the same hole `APPROVED_UNRESOLVED` already closes for
 * unresolved expressions. Keyed this way, `meta: { email }` written on a
 * requester event in some other file fails and names that file, instead of
 * quietly matching an approval that was only ever reviewed for one call site.
 *
 * Fix round 1 on this task: the reviewer proved a shorthand property
 * (`meta: { ..., contactEmail }`) sailed through unnoticed, and once the
 * scanner was rewritten to actually see shorthand properties, three real ones
 * turned up — `oidcSub`, `email` and `groups`, all written by the same event
 * (`src/routes/auth/callback/+server.ts:121`, `staff.login.denied`). Every one
 * names something about a *staff* member, never a requester: spec §10
 * confines the "personal data stays in ip/ua/actor_id" restriction to
 * requester data, and that call site's own long comment explains why naming
 * the staff member's IdP identity here is deliberate and permanent — an
 * access review needs to know which IdP identity a denied login came from
 * long after any `staff_user` row is gone, which `actor_id` alone (there is
 * no `staff_user` row for a denied login) cannot answer.
 *
 * Approving these does not make them harmless: anything here is visible to
 * any `activity:read` consumer, exactly like every other key. Naming them
 * individually — instead of letting them blend into `APPROVED`'s flat list —
 * is the point: an anonymous entry in a flat list is exactly how this stayed
 * invisible.
 */
interface PersonalDataApproval {
	file: string;
	key: string;
	note: string;
}

const APPROVED_PERSONAL_DATA: PersonalDataApproval[] = [
	{
		file: 'src/routes/auth/callback/+server.ts',
		key: 'oidcSub',
		note:
			"the staff member's OIDC subject — auth/callback/+server.ts:121, staff.login.denied. " +
			'Deliberate per that call site’s own comment; spec §10 restricts requester data only.'
	},
	{
		file: 'src/routes/auth/callback/+server.ts',
		key: 'email',
		note:
			"the staff member's email address — auth/callback/+server.ts:121, staff.login.denied. " +
			'Same deliberate exception as `oidcSub`.'
	},
	{
		file: 'src/routes/auth/callback/+server.ts',
		key: 'groups',
		note:
			"the staff member's IdP group memberships — auth/callback/+server.ts:121, staff.login.denied. " +
			'Same deliberate exception as `oidcSub`.'
	}
];

function isApprovedPersonalData(file: string, key: string): boolean {
	return APPROVED_PERSONAL_DATA.some((entry) => entry.file === file && entry.key === key);
}

/**
 * A `meta` value (or a spread inside one) the AST walk below cannot resolve
 * into literal keys, keyed by **file and expression** rather than by file
 * alone (fix round 1, Minor A): keying by file alone would let a second,
 * different unresolved reference in an already-listed file pass silently.
 * `expr` is the exact (whitespace-normalised) source text of the unresolved
 * node — a bare spread target (`parsed.data`, `extra`), a whole non-literal
 * `meta:` value, or a shorthand `{ meta }` naming the identifier `meta`
 * itself. Each entry is read and checked for personal data by hand, the same
 * as any key in `APPROVED`, and documents what it publishes so the review is
 * legible without re-deriving it.
 */
interface UnresolvedApproval {
	file: string;
	expr: string;
	note: string;
}

const APPROVED_UNRESOLVED: UnresolvedApproval[] = [
	{
		file: 'src/routes/(admin)/admin/rules/new/+page.server.ts',
		expr: 'parsed.data',
		note: 'ruleSchema (pattern, action, tiers, priority, requiredLabelId, note) — access_rule.created; operator policy.'
	},
	{
		file: 'src/routes/(admin)/admin/groups/+page.server.ts',
		expr: 'parsed.data',
		note: 'groupSchema (slug, position, ndaTemplateId) — access_group.created; operator configuration.'
	},
	{
		file: 'src/routes/(admin)/admin/agreements/new/+page.server.ts',
		expr: 'parsed.data',
		note: 'templateSchema (slug) — nda_template.created; operator configuration.'
	},
	{
		file: 'src/routes/auth/callback/+server.ts',
		expr: 'extra',
		note:
			"recordFailure's ad hoc `extra` param (idp error code/description, missing-claim flags) — " +
			'staff.login_failed has no requester at all, so there is nothing of theirs to leak.'
	},
	{
		file: 'src/lib/server/admin/actions.ts',
		expr: 'opts.meta?.(data) ?? (data as Record<string, unknown>)',
		note:
			"saveMetaAction's default meta, spreading whatever schema each of its nine callers " +
			'passes (agreements/nda_template, documents, faq/answer, certifications, controls, ' +
			'subprocessors, updates, groups/access_group, rules/access_rule via saveMeta). This ' +
			'approves every field of all nine schemas, resolved at runtime — there is no key-level ' +
			'protection here at all. Closing that would mean statically resolving an arbitrary ' +
			'caller-supplied Zod schema, which is more work than the guard it would protect, so this ' +
			'is a deliberate deferral, not a verified-safe call site; what it buys is that the call ' +
			'site is now named here instead of silently unresolved. Not every field is portal-public: ' +
			'groupSchema carries slug, position and ndaTemplateId (internal bundling, never shown), ' +
			'and ruleSchema carries note (500 characters of operator free text, src/lib/server/' +
			'access/rules.ts). Adding a field to either schema publishes it through activity:read ' +
			'without this test failing — that check has to happen at the schema, not here.'
	},
	{
		file: 'src/lib/server/egress/endpoints.ts',
		expr: 'meta',
		note:
			"recordEndpointEvent's `meta` parameter — its call sites pass name, format, patterns, " +
			'reason, enabled, skippedBacklog and secretVersion: all event-endpoint configuration, no ' +
			'personal data.'
	}
];

function isApprovedUnresolved(file: string, expr: string): boolean {
	return APPROVED_UNRESOLVED.some((entry) => entry.file === file && entry.expr === expr);
}

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return path.endsWith('.ts') || path.endsWith('.svelte') ? [path] : [];
	});
}

/** Collapses whitespace so a reformat alone does not change an expression's identity. */
function normalize(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

function propertyNameText(name: ts.PropertyName): string {
	if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
	if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
	return name.getText();
}

function unwrapParens(node: ts.Expression): ts.Expression {
	while (ts.isParenthesizedExpression(node)) node = node.expression;
	return node;
}

/**
 * Every statically-known key a `meta:` value publishes, walking the real
 * TypeScript AST rather than regexing braces — the brief's original regex
 * approach (matching `identifier:` pairs inside brace-matched text) is blind
 * to three shapes fix round 1 found live in the tree: a shorthand property
 * (`meta: { oidcSub: sub, email, groups }` — `email` and `groups` carry no
 * colon), a computed key (`{ [x]: y }` — the name isn't text at all), and
 * `meta` passed as a bare identifier or handed a whole non-literal expression
 * rather than an object literal (`egress/endpoints.ts`'s `{ ..., meta }`,
 * `admin/actions.ts`'s `opts.meta?.(data) ?? (data as Record<string,
 * unknown>)`) — none of which contain a `meta: {` substring for the old
 * scanner to even find.
 *
 * A conditional (`cond ? { a: 1 } : { b: 2 }`) is resolved into both
 * branches — `verify.ts`'s conditional spreads are exactly this shape, and
 * their keys are ordinary literal text once you look inside the ternary. A
 * spread is resolved by recursing into its expression; when that expression
 * is itself not an object literal or a conditional of them (a bare `parsed
 * .data`, `extra`, or the whole non-literal `meta:` value), it is unresolved
 * and reported for `APPROVED_UNRESOLVED` rather than silently contributing no
 * keys — the failure mode the brief's plain regex had.
 */
function collectMetaKeys(
	expr: ts.Expression,
	file: string,
	source: ts.SourceFile,
	keys: { file: string; key: string }[],
	unresolved: { file: string; expr: string }[]
): void {
	const inner = unwrapParens(expr);

	if (ts.isObjectLiteralExpression(inner)) {
		for (const prop of inner.properties) {
			if (ts.isPropertyAssignment(prop)) {
				if (ts.isComputedPropertyName(prop.name)) {
					unresolved.push({ file, expr: normalize(prop.getText(source)) });
				} else {
					keys.push({ file, key: propertyNameText(prop.name) });
				}
			} else if (ts.isShorthandPropertyAssignment(prop)) {
				keys.push({ file, key: prop.name.text });
			} else if (ts.isSpreadAssignment(prop)) {
				collectMetaKeys(prop.expression, file, source, keys, unresolved);
			} else {
				// A method or accessor inside a data literal would be unusual and is
				// not a key the regex-based scanner could have named either —
				// conservatively unresolved rather than silently skipped.
				unresolved.push({ file, expr: normalize(prop.getText(source)) });
			}
		}
		return;
	}

	if (ts.isConditionalExpression(inner)) {
		collectMetaKeys(inner.whenTrue, file, source, keys, unresolved);
		collectMetaKeys(inner.whenFalse, file, source, keys, unresolved);
		return;
	}

	// Anything else — an identifier, a call, a `??`/`||` expression, a type
	// assertion — is a reference whose keys live in a schema or a caller far
	// from this line, exactly the shape `APPROVED_UNRESOLVED` exists for.
	unresolved.push({ file, expr: normalize(inner.getText(source)) });
}

/** The object literal's own `meta` property, however it is spelled. */
function findMetaProperty(
	object: ts.ObjectLiteralExpression
): ts.ObjectLiteralElementLike | undefined {
	return object.properties.find(
		(prop) => prop.name !== undefined && propertyNameText(prop.name) === 'meta'
	);
}

describe('audit meta keys are an approved, published set', () => {
	it('publishes no key, and no unresolved meta expression, that is not approved', () => {
		const found: { file: string; key: string }[] = [];
		const unresolved: { file: string; expr: string }[] = [];

		for (const file of sourceFiles('src')) {
			const text = readFileSync(file, 'utf8');
			if (!text.includes('recordEvent')) continue;

			// `.svelte` files never call the server-only `recordEvent`, so this
			// only ever parses `.ts` — real TypeScript syntax throughout.
			const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

			const visit = (node: ts.Node): void => {
				if (
					ts.isCallExpression(node) &&
					ts.isIdentifier(node.expression) &&
					node.expression.text === 'recordEvent'
				) {
					// `recordEvent(db, input)` — positional, not "whichever argument
					// happens to be an object literal": that search silently skipped a
					// call written `recordEvent(db, someVar)` rather than reporting it
					// (fix round 2), the same class of hole the AST rewrite exists to
					// close. Every call site is a literal today, so this only changes
					// what a future non-literal second argument does — it now fails
					// loudly instead of contributing nothing.
					const configArg = node.arguments[1];

					if (configArg && ts.isObjectLiteralExpression(configArg)) {
						const metaProp = findMetaProperty(configArg);

						if (metaProp && ts.isPropertyAssignment(metaProp)) {
							collectMetaKeys(metaProp.initializer, file, source, found, unresolved);
						} else if (metaProp && ts.isShorthandPropertyAssignment(metaProp)) {
							// `{ ..., meta }` — the value is the identifier `meta` itself.
							unresolved.push({ file, expr: normalize(metaProp.name.text) });
						}
						// No `meta` property at all (e.g. `requester.signed_in`) is not a
						// failure — plenty of events carry none.
					} else if (configArg) {
						unresolved.push({ file, expr: normalize(configArg.getText(source)) });
					}
				}

				ts.forEachChild(node, visit);
			};

			visit(source);
		}

		const unapproved = unresolved.filter((entry) => !isApprovedUnresolved(entry.file, entry.expr));
		const unapprovedKeys = found.filter(
			(entry) => !APPROVED.includes(entry.key) && !isApprovedPersonalData(entry.file, entry.key)
		);

		// A scan that finds nothing is a broken scan, not a clean tree.
		expect(found.length).toBeGreaterThan(0);
		expect(unapproved).toEqual([]);
		expect(unapprovedKeys).toEqual([]);
	});
});
