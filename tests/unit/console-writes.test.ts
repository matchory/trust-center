import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// A console route on operations writes only through them, followed call by call through every
// helper. Not seen: calls through an interface, functions passed as values, raw `execute` SQL.
const ROOT = process.cwd();
const ADMIN_ROUTES = 'src/routes/(admin)/admin';

/** The ways into an operation; a path that reaches one has done its writing there. */
const THROUGH_OPERATIONS = new Set(['runOperation', 'formAction', 'runConsoleOperation']);

/** A route's own writes that are not content, named by table so a new kind fails. */
const ROUTE_TABLES = new Set(['rateLimit']);

const routes = readdirSync(ADMIN_ROUTES, { recursive: true, encoding: 'utf8' })
	.filter((file) => file.endsWith('+page.server.ts'))
	.map((file) => join(ADMIN_ROUTES, file))
	.filter((file) => /\bformAction\b/.test(readFileSync(file, 'utf8')))
	.sort();

// A route that is not on operations, as the walk's own control (see below).
const CONTROL_ROUTE = join(ADMIN_ROUTES, 'requests/[id=uuid]/+page.server.ts');

const program = ts.createProgram([...routes, CONTROL_ROUTE], {
	target: ts.ScriptTarget.ES2022,
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
	allowImportingTsExtensions: true,
	noEmit: true,
	strict: true,
	skipLibCheck: true,
	types: [],
	baseUrl: ROOT,
	paths: { '$lib/*': ['src/lib/*'], $lib: ['src/lib'] }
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

function callee(call: ts.CallExpression): ts.Symbol | undefined {
	const symbol = checker.getSymbolAtLocation(
		ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression
	);
	if (!symbol) return undefined;
	return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The body a declaration runs, when it is a function this project wrote. */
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

/** `db.insert(table)`, `tx.update(table)`, `db.delete(table)` on a drizzle database. */
function databaseWrite(call: ts.CallExpression): string | undefined {
	if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
	const method = call.expression.name.text;
	if (method !== 'insert' && method !== 'update' && method !== 'delete') return undefined;
	const receiver = checker.typeToString(checker.getTypeAtLocation(call.expression.expression));
	if (!/Database|Transaction|\bDb\b/.test(receiver)) return undefined;
	const table = call.arguments[0]?.getText() ?? '?';
	return ROUTE_TABLES.has(table) ? undefined : `${method}(${table})`;
}

/** Every write a route's entry points reach without passing through an operation. */
function writesOutsideOperations(file: string): string[] {
	const source = program.getSourceFile(join(ROOT, file));
	if (!source) throw new Error(`${file} is not in the program`);
	const found: string[] = [];
	const walked = new Set<ts.Node>();

	function walk(node: ts.Node, path: string[]) {
		if (ts.isCallExpression(node)) {
			const write = databaseWrite(node);
			if (write) found.push([...path, `${write} at ${where(node)}`].join(' -> '));

			const symbol = callee(node);
			if (symbol && THROUGH_OPERATIONS.has(symbol.getName())) {
				// The operation's writes are its own; what the route hands it is still read.
				for (const argument of node.arguments) walk(argument, path);
				return;
			}
			for (const declaration of symbol?.declarations ?? []) {
				const next = body(declaration);
				if (next && !walked.has(next)) {
					walked.add(next);
					walk(next, [...path, `${symbol!.getName()} (${where(declaration)})`]);
				}
			}
		}
		ts.forEachChild(node, (child) => walk(child, path));
	}

	for (const statement of source.statements) {
		if (!ts.isVariableStatement(statement)) continue;
		if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
		for (const declaration of statement.declarationList.declarations) {
			const name = declaration.name.getText();
			if ((name === 'actions' || name === 'load') && declaration.initializer) {
				walk(declaration.initializer, [`${name} (${where(declaration)})`]);
			}
		}
	}
	return found;
}

describe('console routes on operations', () => {
	it('are found, and the walk reaches through helpers to the database', () => {
		expect(routes).toContain(join(ADMIN_ROUTES, 'controls/[id=uuid]/+page.server.ts'));
		expect(routes.length).toBeGreaterThan(10);
		// The control: a request decision writes for itself through helpers in other modules.
		const decision = writesOutsideOperations(CONTROL_ROUTE);
		expect(decision.some((path) => path.includes('insert(auditEvent)'))).toBe(true);
		expect(decision.some((path) => path.includes('decideRequest'))).toBe(true);
	});

	it.each(routes)('%s writes nothing except through an operation', (file) => {
		expect(writesOutsideOperations(file)).toEqual([]);
	});
});
