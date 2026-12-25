import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Not seen by this walk: calls through an interface, raw `execute` SQL.
const ROOT = process.cwd();
const ROUTES = 'src/routes';
const ADMIN_ROUTES = `${ROUTES}/(admin)/admin`;

/** A path that reaches one of these has done its writing there. */
const THROUGH_OPERATIONS = new Set(['runOperation', 'formAction', 'runConsoleOperation']);

/** A route's own writes that are not content. */
const ROUTE_TABLES = new Set(['rateLimit']);

/** The content types whose only writer is an operation. */
const CONTENT_TABLES =
	/^(answer|certification|control|document|ndaTemplate|posture|subprocessor|update)(?!Group\b)/i;

const routes = readdirSync(ROUTES, { recursive: true, encoding: 'utf8' })
	.filter((file) => /\+(page\.server|layout\.server|server)\.ts$/.test(file))
	.map((file) => join(ROUTES, file))
	.sort();

/** Named by a call and not only by an import, whichever adapter it is. */
const onOperations = routes.filter(
	(file) =>
		file.startsWith(ADMIN_ROUTES) &&
		/\b(formAction|saveAction|removeTranslationAction|runConsoleOperation)\(/.test(
			readFileSync(file, 'utf8')
		)
);

/** An access decision about content, not an edit of it. */
const ACCESS_WRITES: Record<string, string> = {
	// Membership in a group moves the version of the documents it is about.
	'(admin)/admin/groups/[id=uuid]/+page.server.ts': 'update(document)',
	// The version keeps when it was first accepted.
	'(portal)/access/agreements/[templateId=uuid]/+page.server.ts': 'update(ndaTemplateVersion)'
};

const CONTROL_ROUTE = join(ADMIN_ROUTES, 'requests/[id=uuid]/+page.server.ts');
const EXPORTS = new Set(['actions', 'load', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

const program = ts.createProgram(routes, {
	target: ts.ScriptTarget.ES2022,
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
	allowImportingTsExtensions: true,
	noEmit: true,
	strict: true,
	skipLibCheck: true,
	types: []
});
const checker = program.getTypeChecker();

const where = (node: ts.Node) => {
	const file = node.getSourceFile();
	const { line } = file.getLineAndCharacterOfPosition(node.getStart());
	return `${relative(ROOT, file.fileName).split(sep).join('/')}:${line + 1}`;
};

const inProject = (node: ts.Node) => {
	const file = relative(ROOT, node.getSourceFile().fileName);
	return file.startsWith('src') && !node.getSourceFile().isDeclarationFile;
};

function named(node: ts.Expression): ts.Symbol | undefined {
	const symbol = checker.getSymbolAtLocation(
		ts.isPropertyAccessExpression(node) ? node.name : node
	);
	if (!symbol) return undefined;
	return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

function body(declaration: ts.Declaration): ts.Node | undefined {
	if (!inProject(declaration)) return undefined;
	if (
		ts.isFunctionDeclaration(declaration) ||
		ts.isMethodDeclaration(declaration) ||
		ts.isFunctionExpression(declaration) ||
		ts.isArrowFunction(declaration)
	) {
		return declaration.body;
	}
	if (
		(ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)) &&
		declaration.initializer &&
		(ts.isArrowFunction(declaration.initializer) ||
			ts.isFunctionExpression(declaration.initializer))
	) {
		return declaration.initializer.body;
	}
	return undefined;
}

function databaseWrite(call: ts.CallExpression): string | undefined {
	if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
	const method = call.expression.name.text;
	if (method !== 'insert' && method !== 'update' && method !== 'delete') return undefined;
	const receiver = checker.typeToString(checker.getTypeAtLocation(call.expression.expression));
	if (!/Database|Transaction|\bDb\b/.test(receiver)) return undefined;
	const table = call.arguments[0]?.getText() ?? '?';
	return ROUTE_TABLES.has(table) ? undefined : `${method}(${table})`;
}

function writesOutsideOperations(file: string): string[] {
	const source = program.getSourceFile(join(ROOT, file));
	if (!source) throw new Error(`${file} is not in the program`);
	const found: string[] = [];
	const walked = new Set<ts.Node>();

	function follow(symbol: ts.Symbol | undefined, path: string[]) {
		for (const declaration of symbol?.declarations ?? []) {
			const next = body(declaration);
			if (next && !walked.has(next)) {
				walked.add(next);
				walk(next, [...path, `${symbol!.getName()} (${where(declaration)})`]);
			}
		}
	}

	function enter(node: ts.Expression, path: string[]) {
		if (ts.isIdentifier(node)) follow(named(node), path);
		walk(node, path);
	}

	function walk(node: ts.Node, path: string[]) {
		if (ts.isCallExpression(node)) {
			const write = databaseWrite(node);
			if (write) found.push([...path, `${write} at ${where(node)}`].join(' -> '));

			const symbol = named(node.expression);
			if (symbol && THROUGH_OPERATIONS.has(symbol.getName())) {
				for (const argument of node.arguments) enter(argument, path);
				return;
			}
			follow(symbol, path);
			for (const argument of node.arguments) {
				if (ts.isIdentifier(argument)) follow(named(argument), path);
			}
		}
		ts.forEachChild(node, (child) => walk(child, path));
	}

	for (const statement of source.statements) {
		if (!ts.isVariableStatement(statement)) continue;
		if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
		for (const declaration of statement.declarationList.declarations) {
			const name = declaration.name.getText();
			if (EXPORTS.has(name) && declaration.initializer) {
				enter(declaration.initializer, [`${name} (${where(declaration)})`]);
			}
		}
	}
	return found;
}

describe('what a route writes', () => {
	it('is found through helpers, down to the database', () => {
		expect(routes.length).toBeGreaterThan(100);
		const decision = writesOutsideOperations(CONTROL_ROUTE);
		expect(decision.some((path) => path.includes('insert(auditEvent)'))).toBe(true);
		expect(decision.some((path) => path.includes('decideRequest'))).toBe(true);
	});

	it('covers every way a console route calls an operation', () => {
		for (const route of [
			'controls/[id=uuid]/+page.server.ts',
			'subprocessors/new/+page.server.ts',
			'faq/import/+page.server.ts',
			'insights/export/[metric]/+server.ts'
		]) {
			expect(onOperations).toContain(join(ADMIN_ROUTES, route));
		}
	});

	it.each(onOperations)('%s writes nothing except through an operation', (file) => {
		expect(writesOutsideOperations(file)).toEqual([]);
	});

	it.each(routes)('%s writes no content except through an operation', (file) => {
		const content = writesOutsideOperations(file)
			.map((path) => /((?:insert|update|delete)\((.*)\)) at [^ ]+$/s.exec(path)!)
			.filter(([, , table]) => CONTENT_TABLES.test(table!))
			.map(([, write]) => write);
		const allowed = ACCESS_WRITES[relative(ROUTES, file)];
		expect([...new Set(content)]).toEqual(allowed ? [allowed] : []);
	});
});
