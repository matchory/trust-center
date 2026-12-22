import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import {
	applyMetaFreeze,
	DROPPED_KEYS_META_KEY,
	META_KEYS,
	MetaKeyNotDeclared,
	reportUndeclaredMetaKeys,
	WITHHELD_META_KEYS,
	withholdMeta
} from '../../src/lib/server/audit/meta-keys';

/**
 * Keyed by file and expression, so a second dynamic action in a listed file does not inherit its
 * entry.
 */

interface DynamicActionSite {
	file: string;
	expr: string;
	actions: readonly string[];
	note: string;
}

/** Nothing writes these any more, but the log is append-only and the feed still serves them. */
const HISTORIC = new Set(['api_token.created', 'api_token.revoked']);

/** Written in a migration's SQL, where no call site can be walked: its file is read instead. */
const MIGRATION_KEYS = [
	{
		file: 'drizzle/0056_posture_published_means_shown.sql',
		action: 'posture.updated',
		key: 'reason'
	}
] as const;

const DYNAMIC_ACTION_SITES: DynamicActionSite[] = [
	{
		file: 'src/lib/server/ops/content/categories.ts',
		expr: '`${kind.type}.created`',
		actions: ['answer_category.created', 'document_category.created', 'control_group.created'],
		note: 'The shared category operations, one `type` per kind: answer-categories.ts, document-categories.ts and control-groups.ts.'
	},
	{
		file: 'src/lib/server/ops/content/categories.ts',
		expr: '`${kind.type}.updated`',
		actions: ['answer_category.updated', 'document_category.updated', 'control_group.updated'],
		note: 'The shared category operations, one `type` per kind: answer-categories.ts, document-categories.ts and control-groups.ts.'
	},
	{
		file: 'src/lib/server/ops/content/categories.ts',
		expr: '`${kind.type}.deleted`',
		actions: ['answer_category.deleted', 'document_category.deleted', 'control_group.deleted'],
		note: 'The shared category operations, one `type` per kind: answer-categories.ts, document-categories.ts and control-groups.ts.'
	},
	{
		file: 'src/lib/server/ops/content/controls.ts',
		expr: "resolveMetaAction('control', meta, (data) => data.published)",
		actions: ['control.updated', 'control.published'],
		note: 'controls.update, naming its event exactly as the console editor does.'
	},
	{
		file: 'src/lib/server/ops/content/answers.ts',
		expr: "resolveMetaAction('answer', meta, (d) => d.published && d.tier === 'public')",
		actions: ['answer.updated', 'answer.published'],
		note: 'answers.update, naming its event exactly as the console editor does.'
	},
	{
		file: 'src/lib/server/ops/content/certifications.ts',
		expr: "resolveMetaAction('certification', meta, (data) => data.published)",
		actions: ['certification.updated', 'certification.published'],
		note: 'certifications.update, naming its event exactly as the console editor does.'
	},
	{
		file: 'src/lib/server/ops/content/posture.ts',
		expr: "resolveMetaAction('posture', meta, (data) => data.published)",
		actions: ['posture.updated', 'posture.published'],
		note: 'posture.update, naming its event exactly as the console editor does.'
	},
	{
		file: 'src/lib/server/ops/content/subprocessors.ts',
		expr: "resolveMetaAction('subprocessor', meta, (data) => data.published)",
		actions: ['subprocessor.updated', 'subprocessor.published'],
		note: 'subprocessors.update, naming its event exactly as the console editor does.'
	},
	{
		file: 'src/lib/server/ops/content/updates.ts',
		expr: "resolveMetaAction( 'update', meta, (data) => data.publishedAt !== null && Date.parse(data.publishedAt) <= ctx.now.getTime() )",
		actions: ['update.updated', 'update.published'],
		note: 'updates.update, naming its event exactly as the console editor does: live when dated now or earlier.'
	},
	{
		file: 'src/lib/server/oauth/tokens.ts',
		expr: 'action',
		actions: ['oauth_grant.code_exchanged', 'oauth_grant.token_refreshed'],
		note: 'recordIssued’s `action` parameter, whose type annotation is these two.'
	},
	{
		file: 'src/lib/server/oauth/tokens.ts',
		expr: 'REFUSAL_ACTION[input.kind]',
		actions: [
			'oauth_grant.code_exchange_refused',
			'oauth_grant.refresh_refused',
			'oauth_grant.access_token_refused'
		],
		note: 'recordTokenRefusal: a refused code, refresh token or access token.'
	},
	{
		file: 'src/lib/server/access/verify.ts',
		expr: '`access_request.${status}`',
		actions: ['access_request.pending', 'access_request.approved', 'access_request.denied'],
		note: 'the auto-decision: `pending` when a rule blocked, else the rule action’s outcome.'
	},
	{
		file: 'src/routes/(admin)/admin/requests/[id=uuid]/+page.server.ts',
		expr: '`access_request.${decided.status}`',
		actions: ['access_request.approved', 'access_request.denied', 'access_request.info_requested'],
		note: 'decideRequest’s three outcomes. `unverified` and `pending` are not decisions.'
	},
	{
		file: 'src/lib/server/egress/endpoints.ts',
		expr: 'action',
		actions: ['event_endpoint.created', 'event_endpoint.updated', 'event_endpoint.deleted'],
		note: 'recordEndpointEvent’s `action` parameter, whose type annotation is these three.'
	}
];

interface UnresolvedMeta {
	file: string;
	expr: string;
	schema?: { module: string; name: string };
	keys?: readonly string[];
	resolvedBy?: string;
	note: string;
}

const UNRESOLVED_META: UnresolvedMeta[] = [
	{
		file: 'src/lib/server/oauth/grants.ts',
		expr: 'input.reason !== undefined && { reason: input.reason }',
		keys: ['reason'],
		note: 'Only on a revocation the server made itself: a replayed code or refresh token.'
	},
	{
		file: 'src/lib/server/ops/content/controls.ts',
		expr: 'meta',
		keys: ['slug', 'groupId', 'status', 'published'],
		note: 'controls.update spreads its parsed input minus id, expectedUpdatedAt and evidence.'
	},
	{
		file: 'src/lib/server/ops/content/controls.ts',
		expr: 'ctx.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'Set only when a person confirmed an agent’s pending action (operations spec §Agent modes).'
	},
	{
		file: 'src/lib/server/ops/content/answers.ts',
		expr: 'meta',
		keys: ['slug', 'categoryId', 'published', 'tier', 'ownerStaffId', 'reviewIntervalDays'],
		note: 'answers.update spreads its parsed input minus id and expectedUpdatedAt.'
	},
	{
		file: 'src/lib/server/ops/content/answers.ts',
		expr: 'ctx.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'Set only when a person confirmed an agent’s pending action (operations spec §Agent modes).'
	},
	{
		file: 'src/lib/server/ops/content/certifications.ts',
		expr: 'meta',
		keys: [
			'slug',
			'framework',
			'issuer',
			'published',
			'certificateDocumentId',
			'validFrom',
			'validUntil'
		],
		note: 'certifications.update spreads its parsed input minus id and expectedUpdatedAt, dates as Dates.'
	},
	{
		file: 'src/lib/server/ops/content/certifications.ts',
		expr: 'ctx.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'Set only when a person confirmed an agent’s pending action (operations spec §Agent modes).'
	},
	{
		file: 'src/lib/server/ops/content/subprocessors.ts',
		expr: 'meta',
		keys: [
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
			'endedAt'
		],
		note: 'subprocessors.update spreads its parsed input minus id and expectedUpdatedAt, dates as Dates.'
	},
	{
		file: 'src/lib/server/ops/content/subprocessors.ts',
		expr: 'ctx.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'Set only when a person confirmed an agent’s pending action (operations spec §Agent modes).'
	},
	{
		file: 'src/lib/server/ops/content/updates.ts',
		expr: 'meta',
		keys: ['slug', 'kind', 'publishedAt', 'subprocessorIds', 'removedSubprocessorIds'],
		note: 'updates.update spells its meta out from its parsed input, the date as an ISO string; every subprocessor named, and those named as removals.'
	},
	{
		file: 'src/lib/server/ops/content/updates.ts',
		expr: 'ctx.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'Set only when a person confirmed an agent’s pending action (operations spec §Agent modes).'
	},
	{
		file: 'src/lib/server/ops/content/posture.ts',
		expr: 'meta',
		keys: ['slug', 'status', 'linkKind', 'linkDocumentId', 'linkSection', 'linkUrl', 'published'],
		note: 'posture.update spells its meta out from its parsed input, minus id and expectedUpdatedAt.'
	},
	{
		file: 'src/lib/server/ops/content/posture.ts',
		expr: 'ctx.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'Set only when a person confirmed an agent’s pending action (operations spec §Agent modes).'
	},
	{
		file: 'src/lib/server/ops/content/documents.ts',
		expr: 'ctx.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'Set only when a person confirmed an agent’s pending action (operations spec §Agent modes).'
	},
	{
		file: 'src/lib/server/ops/content/agreements.ts',
		expr: 'ctx.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'Set only when a person confirmed an agent’s pending action (operations spec §Agent modes).'
	},
	{
		file: 'src/lib/server/content/documents.ts',
		expr: 'input.confirmation',
		keys: ['confirmedVia', 'confirmedBy', 'pendingActionId'],
		note: 'document_file.deleted: set only when a person confirmed an agent’s pending deletion (operations spec §Agent modes).'
	},
	{
		file: 'src/routes/(admin)/admin/groups/+page.server.ts',
		expr: 'parsed.data',
		schema: { module: 'src/lib/server/access/groups.ts', name: 'groupSchema' },
		note: 'access_group.created spreads the parsed group form. Operator configuration.'
	},
	{
		file: 'src/routes/auth/sso/callback/+server.ts',
		expr: 'extra',
		keys: ['error', 'errorDescription', 'hasSub', 'hasEmail'],
		note:
			'recordFailure’s ad hoc `extra` argument, from its three call sites: the IdP error code ' +
			'and description, and the missing-claim flags. staff.login_failed has no requester at ' +
			'all, so there is nothing of theirs to leak — and a key added to `extra` that is not ' +
			'listed here is now dropped at the write rather than published.'
	},
	{
		file: 'src/lib/server/egress/endpoints.ts',
		expr: 'meta',
		keys: ['name', 'format', 'patterns', 'enabled', 'reason', 'skippedBacklog', 'secretVersion'],
		note:
			'recordEndpointEvent’s `meta` parameter, from its five call sites: endpoint ' +
			'configuration, no personal data. The URL is deliberately absent — it carries a shared ' +
			'secret in its query string (audit sink spec §9).'
	},
	{
		file: 'src/lib/server/admin/actions.ts',
		expr: 'opts.meta?.(data) ?? (data as Record<string, unknown>)',
		resolvedBy: 'check C — the ten saveMetaAction call sites, schema by schema',
		note:
			'saveMetaAction’s default `meta`. This was the blanket approval covering nine content ' +
			'editors: whatever their Zod schemas parsed was published, and adding a field to one ' +
			'kept this test green. Check C resolves each of the ten schemas instead, and the write ' +
			'drops any key the action does not declare.'
	}
];

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		// `.svelte` files never call the server-only `recordEvent`.
		return path.endsWith('.ts') ? [path] : [];
	});
}

function normalize(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

function parse(file: string): ts.SourceFile {
	return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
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

function property(
	object: ts.ObjectLiteralExpression,
	name: string
): ts.ObjectLiteralElementLike | undefined {
	return object.properties.find(
		(prop) => prop.name !== undefined && propertyNameText(prop.name) === name
	);
}

function initializerOf(prop: ts.ObjectLiteralElementLike | undefined): ts.Expression | undefined {
	if (prop && ts.isPropertyAssignment(prop)) return prop.initializer;
	return undefined;
}

function modulePath(specifier: string, fromFile: string): string | null {
	if (specifier.startsWith('#lib/')) return `src/lib/${specifier.slice('#lib/'.length)}`;
	if (specifier.startsWith('.')) return `${join(dirname(fromFile), specifier)}.ts`;
	return null;
}

function importSource(file: string, source: ts.SourceFile, name: string): string | null {
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement)) continue;
		const bindings = statement.importClause?.namedBindings;
		if (!bindings || !ts.isNamedImports(bindings)) continue;
		if (!bindings.elements.some((element) => element.name.text === name)) continue;
		if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
		return modulePath(statement.moduleSpecifier.text, file);
	}
	return null;
}

function exportedConst(source: ts.SourceFile, name: string): ts.Expression | undefined {
	for (const statement of source.statements) {
		if (!ts.isVariableStatement(statement)) continue;
		for (const decl of statement.declarationList.declarations) {
			if (ts.isIdentifier(decl.name) && decl.name.text === name) return decl.initializer;
		}
	}
	return undefined;
}

interface Located {
	expr: ts.Expression;
	file: string;
	source: ts.SourceFile;
}

/**
 * Resolves only a body that is one `return { … }`; anything else stays unresolved and has to be
 * approved.
 */
function returnedObjectLiteral(name: string, file: string, source: ts.SourceFile): Located | null {
	const search = (target: string, inFile: string, inSource: ts.SourceFile): Located | null => {
		for (const statement of inSource.statements) {
			if (!ts.isFunctionDeclaration(statement) || statement.name?.text !== target) continue;
			const body = statement.body;
			if (!body || body.statements.length !== 1) return null;
			const only = body.statements[0]!;
			if (!ts.isReturnStatement(only) || !only.expression) return null;
			return { expr: only.expression, file: inFile, source: inSource };
		}
		return null;
	};

	const local = search(name, file, source);
	if (local) return local;

	const from = importSource(file, source, name);
	if (!from) return null;
	const imported = parse(from);
	return search(name, from, imported);
}

/**
 * Through the AST: a regex over `identifier:` misses shorthands, computed keys and a non-literal
 * `meta`.
 */
function collectMetaKeys(
	expr: ts.Expression,
	file: string,
	source: ts.SourceFile,
	keys: string[],
	unresolved: string[]
): void {
	const inner = unwrapParens(expr);

	if (ts.isObjectLiteralExpression(inner)) {
		for (const prop of inner.properties) {
			if (ts.isPropertyAssignment(prop)) {
				if (ts.isComputedPropertyName(prop.name)) unresolved.push(normalize(prop.getText(source)));
				else keys.push(propertyNameText(prop.name));
			} else if (ts.isShorthandPropertyAssignment(prop)) {
				keys.push(prop.name.text);
			} else if (ts.isSpreadAssignment(prop)) {
				collectMetaKeys(prop.expression, file, source, keys, unresolved);
			} else {
				unresolved.push(normalize(prop.getText(source)));
			}
		}
		return;
	}

	// `undefined` publishes no key: `recordEvent` stores `null`.
	if (ts.isIdentifier(inner) && inner.text === 'undefined') return;

	if (ts.isConditionalExpression(inner)) {
		collectMetaKeys(inner.whenTrue, file, source, keys, unresolved);
		collectMetaKeys(inner.whenFalse, file, source, keys, unresolved);
		return;
	}

	if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression)) {
		const returned = returnedObjectLiteral(inner.expression.text, file, source);
		if (returned) {
			collectMetaKeys(returned.expr, returned.file, returned.source, keys, unresolved);
			return;
		}
	}

	unresolved.push(normalize(inner.getText(source)));
}

/** Throws on a shape it cannot read: an empty key set would pass as an approval. */
function zodObjectKeys(expr: ts.Expression, file: string, source: ts.SourceFile): string[] {
	const inner = unwrapParens(expr);

	// A refinement adds no field, so the object it wraps is the schema.
	if (
		ts.isCallExpression(inner) &&
		ts.isPropertyAccessExpression(inner.expression) &&
		['refine', 'superRefine'].includes(inner.expression.name.text)
	) {
		return zodObjectKeys(inner.expression.expression, file, source);
	}

	if (
		ts.isCallExpression(inner) &&
		ts.isPropertyAccessExpression(inner.expression) &&
		inner.expression.name.text === 'object'
	) {
		const shape = inner.arguments[0];
		if (shape && ts.isObjectLiteralExpression(shape)) {
			return shape.properties.flatMap((prop) => (prop.name ? [propertyNameText(prop.name)] : []));
		}
	}

	if (ts.isIdentifier(inner)) {
		const from = importSource(file, source, inner.text);
		if (from) {
			const imported = parse(from);
			const declared = exportedConst(imported, inner.text);
			if (declared) return zodObjectKeys(declared, from, imported);
		}
		const local = exportedConst(source, inner.text);
		if (local) return zodObjectKeys(local, file, source);
	}

	throw new Error(
		`${file}: cannot resolve the Zod schema \`${normalize(inner.getText(source))}\`. ` +
			'Teach zodObjectKeys the new shape — an unresolved schema must not become an approval.'
	);
}

function schemaKeys(ref: { module: string; name: string }): string[] {
	const source = parse(ref.module);
	const declared = exportedConst(source, ref.name);
	if (!declared) throw new Error(`${ref.module} exports no \`${ref.name}\``);
	return zodObjectKeys(declared, ref.module, source);
}

interface RecordEventSite {
	file: string;
	line: number;
	actionExpr: string;
	/** Null when `DYNAMIC_ACTION_SITES` must answer. */
	literalActions: string[] | null;
	keys: string[];
	unresolved: string[];
}

function literalActionNames(expr: ts.Expression): string[] | null {
	const inner = unwrapParens(expr);

	if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) return [inner.text];

	if (ts.isConditionalExpression(inner)) {
		const whenTrue = literalActionNames(inner.whenTrue);
		const whenFalse = literalActionNames(inner.whenFalse);
		return whenTrue && whenFalse ? [...whenTrue, ...whenFalse] : null;
	}

	if (
		ts.isCallExpression(inner) &&
		ts.isIdentifier(inner.expression) &&
		inner.expression.text === 'translationAction'
	) {
		const arg = inner.arguments[0];
		if (arg && ts.isStringLiteral(arg)) return [`${arg.text}.translation.updated`];
	}

	return null;
}

function mappedLiteral(arg: ts.Expression | undefined): ts.ObjectLiteralExpression | undefined {
	if (!arg || !ts.isCallExpression(arg) || !ts.isPropertyAccessExpression(arg.expression)) return;
	if (arg.expression.name.text !== 'map') return;
	const callback = arg.arguments[0];
	if (!callback || !ts.isArrowFunction(callback) || ts.isBlock(callback.body)) return;
	const body = unwrapParens(callback.body);
	return ts.isObjectLiteralExpression(body) ? body : undefined;
}

function scanRecordEventSites(): RecordEventSite[] {
	const sites: RecordEventSite[] = [];

	for (const file of sourceFiles('src')) {
		const text = readFileSync(file, 'utf8');
		if (!text.includes('recordEvent')) continue;
		const source = parse(file);

		const visit = (node: ts.Node): void => {
			if (
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				(node.expression.text === 'recordEvent' ||
					// The audit module's own wrapper only forwards its parameter; its callers are scanned
					// instead.
					(node.expression.text === 'recordEvents' && !file.endsWith('server/audit/index.ts')))
			) {
				// By position: searching for an object literal would silently skip `recordEvent(db,
				// someVar)`.
				const configArg =
					node.expression.text === 'recordEvents'
						? (mappedLiteral(node.arguments[1]) ?? node.arguments[1])
						: node.arguments[1];
				const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
				const keys: string[] = [];
				const unresolved: string[] = [];

				if (configArg && ts.isObjectLiteralExpression(configArg)) {
					const actionProp = property(configArg, 'action');
					const actionExpr =
						actionProp && ts.isShorthandPropertyAssignment(actionProp)
							? actionProp.name
							: initializerOf(actionProp);
					const metaProp = property(configArg, 'meta');

					if (metaProp && ts.isPropertyAssignment(metaProp)) {
						collectMetaKeys(metaProp.initializer, file, source, keys, unresolved);
					} else if (metaProp && ts.isShorthandPropertyAssignment(metaProp)) {
						unresolved.push(metaProp.name.text);
					}

					sites.push({
						file,
						line,
						actionExpr: actionExpr ? normalize(actionExpr.getText(source)) : '(no action)',
						literalActions: actionExpr ? literalActionNames(actionExpr) : null,
						keys,
						unresolved
					});
				} else if (configArg) {
					sites.push({
						file,
						line,
						actionExpr: '(non-literal input)',
						literalActions: null,
						keys,
						unresolved: [normalize(configArg.getText(source))]
					});
				}
			}

			ts.forEachChild(node, visit);
		};

		visit(source);
	}

	return sites;
}

interface EditorSite {
	kind: 'meta' | 'translations';
	file: string;
	type: string;
	isPublished: boolean;
	emitted: string[];
}

/**
 * A spread of the rest binding stands for the schema's fields minus those the pattern pulled out.
 */
function overrideKeys(
	override: ts.Expression,
	schemaFields: readonly string[],
	file: string,
	source: ts.SourceFile
): string[] {
	const fn = unwrapParens(override);

	if (ts.isIdentifier(fn)) {
		const returned = returnedObjectLiteral(fn.text, file, source);
		if (!returned) {
			throw new Error(
				`${file}: saveMetaAction \`meta\` names \`${fn.text}\`, which is unresolvable.`
			);
		}
		const keys: string[] = [];
		const unresolved: string[] = [];
		collectMetaKeys(returned.expr, returned.file, returned.source, keys, unresolved);
		if (unresolved.length > 0) {
			throw new Error(`${file}: \`${fn.text}\` has unresolvable parts [${unresolved.join(', ')}].`);
		}
		return keys;
	}

	if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) {
		throw new Error(`${file}: saveMetaAction \`meta\` is not a function literal — cannot resolve.`);
	}

	const pattern = fn.parameters[0]?.name;
	const picked: string[] = [];
	let restName: string | null = null;

	if (pattern && ts.isObjectBindingPattern(pattern)) {
		for (const element of pattern.elements) {
			if (element.dotDotDotToken && ts.isIdentifier(element.name)) restName = element.name.text;
			else picked.push(propertyNameText(element.propertyName ?? (element.name as ts.PropertyName)));
		}
	}

	const body = ts.isBlock(fn.body)
		? fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]!)
			? fn.body.statements[0].expression
			: undefined
		: fn.body;

	if (!body) throw new Error(`${file}: saveMetaAction \`meta\` has no single returned expression.`);

	const keys: string[] = [];
	const unresolved: string[] = [];
	collectMetaKeys(body, file, source, keys, unresolved);

	const rest = restName;
	const remaining = unresolved.filter((expr) => {
		if (rest !== null && expr === rest) {
			keys.push(...schemaFields.filter((field) => !picked.includes(field)));
			return false;
		}
		return true;
	});

	if (remaining.length > 0) {
		throw new Error(
			`${file}: saveMetaAction \`meta\` has unresolvable parts [${remaining.join(', ')}]. ` +
				'An override this file cannot read is a blanket approval by another name.'
		);
	}

	return keys;
}

function scanEditorSites(): EditorSite[] {
	const sites: EditorSite[] = [];

	for (const file of sourceFiles('src')) {
		if (file === join('src', 'lib', 'server', 'admin', 'actions.ts')) continue;
		const text = readFileSync(file, 'utf8');
		if (!text.includes('saveMetaAction') && !text.includes('saveTranslationsAction')) continue;
		const source = parse(file);

		const visit = (node: ts.Node): void => {
			if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
				const helper = node.expression.text;
				const kind =
					helper === 'saveMetaAction'
						? 'meta'
						: helper === 'saveTranslationsAction'
							? 'translations'
							: null;
				const opts = node.arguments[0];

				if (kind && opts && ts.isObjectLiteralExpression(opts)) {
					const typeExpr = initializerOf(property(opts, 'type'));
					if (!typeExpr || !ts.isStringLiteral(typeExpr)) {
						throw new Error(`${file}: ${helper} needs a literal \`type\` to freeze its actions.`);
					}

					const schemaExpr = initializerOf(property(opts, 'schema'));
					const schemaFields = schemaExpr ? zodObjectKeys(schemaExpr, file, source) : [];
					const override = initializerOf(property(opts, 'meta'));

					sites.push({
						kind,
						file,
						type: typeExpr.text,
						isPublished: property(opts, 'isPublished') !== undefined,
						// Recorded inside the helper, which the `recordEvent` scan already sees.
						emitted:
							kind === 'translations'
								? ['locales']
								: override
									? overrideKeys(override, schemaFields, file, source)
									: schemaFields
					});
				}
			}

			ts.forEachChild(node, visit);
		};

		visit(source);
	}

	return sites;
}

function dynamicEntry(site: RecordEventSite): DynamicActionSite | undefined {
	return DYNAMIC_ACTION_SITES.find(
		(entry) => entry.file === site.file && entry.expr === site.actionExpr
	);
}

const ACTIONS_MODULE = join('src', 'lib', 'server', 'admin', 'actions.ts');

function editorActions(editor: EditorSite): string[] {
	if (editor.kind === 'translations') return [`${editor.type}.translation.updated`];
	return editor.isPublished
		? [`${editor.type}.updated`, `${editor.type}.published`]
		: [`${editor.type}.updated`];
}

function actionsFor(site: RecordEventSite, editors: EditorSite[]): string[] {
	if (site.literalActions) return site.literalActions;

	if (site.file === ACTIONS_MODULE) {
		if (site.actionExpr.startsWith('resolveMetaAction(')) {
			return editors.filter((editor) => editor.kind === 'meta').flatMap(editorActions);
		}
		if (site.actionExpr.startsWith('translationAction(')) {
			return editors.filter((editor) => editor.kind === 'translations').flatMap(editorActions);
		}
	}

	const entry = dynamicEntry(site);
	if (entry) return [...entry.actions];

	throw new Error(
		`${site.file}:${site.line}: cannot resolve which action \`${site.actionExpr}\` writes. ` +
			'Add it to DYNAMIC_ACTION_SITES naming every action name it can produce.'
	);
}

function declared(action: string): readonly string[] | undefined {
	return META_KEYS[action];
}

const sites = scanRecordEventSites();
const editors = scanEditorSites();

describe('audit meta keys are frozen per action name', () => {
	it('finds the call sites it is meant to be checking', () => {
		// A scan that finds nothing is a broken scan, not a clean tree.
		expect(sites.length).toBeGreaterThan(40);
		expect(sites.some((site) => site.keys.length > 0)).toBe(true);
		expect(editors.filter((editor) => editor.kind === 'meta')).toHaveLength(2);
		expect(editors.filter((editor) => editor.kind === 'translations').length).toBeGreaterThan(0);
	});

	it('A — declares every key every call site can publish, for that action', () => {
		const undeclared: string[] = [];

		for (const site of sites) {
			for (const action of actionsFor(site, editors)) {
				const keys = declared(action);
				if (keys === undefined) {
					undeclared.push(`${site.file}:${site.line} — action '${action}' is not in META_KEYS`);
					continue;
				}
				for (const key of site.keys) {
					if (!keys.includes(key) && key !== DROPPED_KEYS_META_KEY) {
						undeclared.push(`${site.file}:${site.line} — '${action}' does not declare '${key}'`);
					}
				}
			}
		}

		expect(undeclared).toEqual([]);
	});

	it('B — resolves every unresolvable meta expression by schema or by hand', () => {
		const unapproved: string[] = [];
		const undeclared: string[] = [];

		for (const site of sites) {
			for (const expr of site.unresolved) {
				const entry = UNRESOLVED_META.find(
					(candidate) => candidate.file === site.file && candidate.expr === expr
				);

				if (!entry) {
					unapproved.push(`${site.file}:${site.line} — unresolved meta \`${expr}\``);
					continue;
				}
				if (entry.resolvedBy) continue;

				const actions = actionsFor(site, editors);

				if (entry.schema) {
					const keys = schemaKeys(entry.schema);
					for (const action of actions) {
						for (const key of keys) {
							if (!declared(action)?.includes(key)) {
								undeclared.push(
									`${site.file}:${site.line} — '${action}' does not declare '${key}'`
								);
							}
						}
					}
					continue;
				}

				// The list is the union over a wrapper's call sites, so a key need only be declared for one
				// action.
				for (const key of entry.keys ?? []) {
					if (!actions.some((action) => declared(action)?.includes(key))) {
						undeclared.push(
							`${site.file}:${site.line} — no action of [${actions.join(', ')}] declares '${key}'`
						);
					}
				}
			}
		}

		expect(unapproved).toEqual([]);
		expect(undeclared).toEqual([]);
	});

	/**
	 * Keys only an operation publishes: a person's confirmation is recorded on the operation's own
	 * event.
	 */
	const OPERATION_ONLY_KEYS = ['confirmedVia', 'confirmedBy', 'pendingActionId'];

	it('C — declares exactly what each of the ten content editors publishes', () => {
		const problems: string[] = [];

		for (const editor of editors) {
			if (editor.kind !== 'meta') continue;

			for (const action of editorActions(editor)) {
				const keys = declared(action);
				if (keys === undefined) {
					problems.push(`${editor.file} — action '${action}' is not in META_KEYS`);
					continue;
				}

				for (const field of editor.emitted) {
					if (!keys.includes(field)) {
						problems.push(
							`${editor.file} — '${action}' does not declare '${field}', which this editor ` +
								'publishes. Add it to META_KEYS, or stop publishing it.'
						);
					}
				}

				for (const key of keys) {
					if (OPERATION_ONLY_KEYS.includes(key)) continue;
					if (!editor.emitted.includes(key)) {
						problems.push(
							`${editor.file} — '${action}' declares '${key}', which this editor no longer ` +
								'publishes. Remove the declaration.'
						);
					}
				}
			}
		}

		expect(problems).toEqual([]);
	});

	it('D — declares no action name and no key that nothing emits', () => {
		const emitted = new Set<string>();
		const keysSeen = new Map<string, Set<string>>();

		const note = (action: string, key: string): void => {
			const set = keysSeen.get(action) ?? new Set<string>();
			set.add(key);
			keysSeen.set(action, set);
		};

		for (const site of sites) {
			for (const action of actionsFor(site, editors)) {
				emitted.add(action);
				for (const key of site.keys) note(action, key);

				for (const expr of site.unresolved) {
					const entry = UNRESOLVED_META.find(
						(candidate) => candidate.file === site.file && candidate.expr === expr
					);
					if (!entry || entry.resolvedBy) continue;
					const keys = entry.schema ? schemaKeys(entry.schema) : [...(entry.keys ?? [])];
					for (const key of keys) note(action, key);
				}
			}
		}

		for (const editor of editors) {
			for (const action of editorActions(editor)) {
				for (const key of editor.emitted) note(action, key);
			}
		}

		for (const { file, action, key } of MIGRATION_KEYS) {
			const sql = readFileSync(file, 'utf8');
			if (sql.includes(`'${action}'`) && sql.includes(`'${key}'`)) note(action, key);
		}

		const current = Object.entries(META_KEYS).filter(([action]) => !HISTORIC.has(action));
		const deadActions = current.map(([action]) => action).filter((action) => !emitted.has(action));
		const deadKeys = current.flatMap(([action, keys]) =>
			keys
				.filter((key) => !keysSeen.get(action)?.has(key))
				.map((key) => `'${action}' declares '${key}', which nothing emits`)
		);

		expect(deadActions).toEqual([]);
		expect(deadKeys).toEqual([]);
	});

	/** A withhold for a key nobody declares silently does nothing. */
	it('E — withholds only keys the same action declares', () => {
		const problems: string[] = [];

		for (const [action, withheld] of Object.entries(WITHHELD_META_KEYS)) {
			const keys = declared(action);
			if (keys === undefined) {
				problems.push(
					`WITHHELD_META_KEYS withholds from '${action}', which META_KEYS does not declare. ` +
						'A withhold for an action nothing writes protects nothing.'
				);
				continue;
			}

			for (const key of withheld) {
				if (!keys.includes(key)) {
					problems.push(
						`WITHHELD_META_KEYS withholds '${key}' from '${action}', which does not declare it. ` +
							'Either the name is wrong and the withhold is inert, or the key is gone and the ' +
							'withhold should go with it.'
					);
				}
			}

			if (withheld.length === 0) {
				problems.push(`WITHHELD_META_KEYS has an empty entry for '${action}'; remove it.`);
			}
		}

		expect(problems).toEqual([]);
	});

	it('E — still withholds the staff IdP claims and the IdP error description', () => {
		expect([...(WITHHELD_META_KEYS['staff.login.denied'] ?? [])].sort()).toEqual([
			'email',
			'groups',
			'oidcSub'
		]);
		expect(WITHHELD_META_KEYS['staff.login_failed']).toEqual(['errorDescription']);
	});
});

describe('withholding from a consumer', () => {
	it('drops the withheld keys and keeps the rest of the payload', () => {
		expect(
			withholdMeta('staff.login.denied', {
				oidcSub: 'sub-1',
				email: 'refused@partner.example',
				groups: ['engineering'],
				reason: 'no_role',
				role: null
			})
		).toEqual({ reason: 'no_role', role: null });
	});

	it('returns an unwithheld action’s meta untouched, and the same object', () => {
		// Identity, so the common case allocates no copy.
		const meta = { key: 'strategic-customer' };
		expect(withholdMeta('label.created', meta)).toBe(meta);
	});

	it('is not a personal-data filter — it withholds per action, by name', () => {
		expect(withholdMeta('label.created', { email: 'a@b.example' })).toEqual({
			email: 'a@b.example'
		});
	});
});

describe('the freeze enforces itself at the write', () => {
	const action = 'label.created';

	it('keeps a declared key', () => {
		expect(applyMetaFreeze(action, { key: 'customer' })).toEqual({
			meta: { key: 'customer' },
			dropped: []
		});
	});

	it('drops an undeclared key and names it in the row', () => {
		const result = applyMetaFreeze(action, { key: 'customer', email: 'a@b.example' });

		expect(result.dropped).toEqual(['email']);
		expect(result.meta).toEqual({ key: 'customer', [DROPPED_KEYS_META_KEY]: ['email'] });
		expect(JSON.stringify(result.meta)).not.toContain('a@b.example');
	});

	it('passes an action it has never seen through untouched', () => {
		const meta = { anything: 1 };
		expect(applyMetaFreeze('test.synthetic', meta)).toEqual({ meta, dropped: [] });
	});

	it('writes null rather than an empty object when the caller sent no meta', () => {
		expect(applyMetaFreeze(action, undefined)).toEqual({ meta: null, dropped: [] });
	});

	it('names the action and the key in the error', () => {
		const error = new MetaKeyNotDeclared('label.created', ['email']);
		expect(error.message).toContain('label.created');
		expect(error.message).toContain("'email'");
		expect(error.message).toContain('meta-keys.ts');
	});

	it('is fatal outside a production container, and always logged', () => {
		// Vitest runs with NODE_ENV=test, where a dropped key has to be loud.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			expect(() => reportUndeclaredMetaKeys('label.created', ['email'])).toThrow(
				MetaKeyNotDeclared
			);
			expect(logged).toHaveBeenCalledOnce();
		} finally {
			logged.mockRestore();
		}
	});
});
