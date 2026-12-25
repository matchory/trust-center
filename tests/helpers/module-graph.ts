import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

export type ModuleGraph = ReadonlyMap<string, readonly string[]>;

const GENERATED = /^src\/lib\/paraglide\//;
const EXTENSIONS = ['', '.ts', '.svelte', '.svelte.ts', '/index.ts'];

/** Every module under `src` with those it imports at run time, dynamic imports included. */
export function readModuleGraph(root: string): ModuleGraph {
	const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
		.map((file) => join('src', file))
		.filter((file) => /\.(ts|svelte)$/.test(file) && !/\.d\.ts$/.test(file))
		.filter((file) => !GENERATED.test(file))
		.sort();

	return new Map(
		files.map((file) => {
			const targets = runtimeImports(scriptOf(join(root, file)))
				.map((specifier) => resolveModule(root, file, specifier))
				.filter((target) => target !== null);
			return [file, [...new Set(targets)]];
		})
	);
}

export function scriptOf(path: string): string {
	const source = readFileSync(path, 'utf8');
	if (!path.endsWith('.svelte')) return source;
	return [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)]
		.map((match) => match[1])
		.join('\n');
}

export function runtimeImports(source: string): string[] {
	const found: string[] = [];
	const add = (node: ts.Node | undefined) => {
		if (node && ts.isStringLiteralLike(node)) found.push(node.text);
	};

	const visit = (node: ts.Node): void => {
		if (ts.isImportDeclaration(node)) {
			if (!importsOnlyTypes(node.importClause)) add(node.moduleSpecifier);
		} else if (ts.isExportDeclaration(node)) {
			if (!exportsOnlyTypes(node)) add(node.moduleSpecifier);
		} else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
			add(node.arguments[0]);
		}
		ts.forEachChild(node, visit);
	};
	visit(ts.createSourceFile('module.ts', source, ts.ScriptTarget.Latest));
	return found;
}

function importsOnlyTypes(clause: ts.ImportClause | undefined): boolean {
	if (!clause) return false;
	if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
	const named = clause.namedBindings;
	return !clause.name && !!named && ts.isNamedImports(named) && allTypes(named.elements);
}

function exportsOnlyTypes(node: ts.ExportDeclaration): boolean {
	const clause = node.exportClause;
	return node.isTypeOnly || (!!clause && ts.isNamedExports(clause) && allTypes(clause.elements));
}

const allTypes = (elements: readonly { isTypeOnly: boolean }[]) =>
	elements.length > 0 && elements.every((element) => element.isTypeOnly);

function resolveModule(root: string, from: string, specifier: string): string | null {
	let base: string;
	if (specifier.startsWith('.')) base = resolve(root, dirname(from), specifier);
	else if (/^[#$]lib\//.test(specifier)) base = join(root, 'src/lib', specifier.slice(5));
	else return null;

	const path = EXTENSIONS.map((extension) => base + extension).find(
		(candidate) => existsSync(candidate) && statSync(candidate).isFile()
	);
	return path ? relative(root, path) : null;
}

/** The strongly connected groups of modules, each of them at least one import cycle. */
export function importCycles(graph: ModuleGraph): string[][] {
	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const stack: string[] = [];
	const cycles: string[][] = [];

	const visit = (module: string): void => {
		index.set(module, index.size);
		low.set(module, index.get(module)!);
		stack.push(module);
		for (const target of graph.get(module) ?? []) {
			if (!index.has(target)) {
				visit(target);
				low.set(module, Math.min(low.get(module)!, low.get(target)!));
			} else if (stack.includes(target)) {
				low.set(module, Math.min(low.get(module)!, index.get(target)!));
			}
		}
		if (low.get(module) !== index.get(module)) return;
		const group = stack.splice(stack.indexOf(module));
		if (group.length > 1 || graph.get(module)?.includes(module)) cycles.push(group.sort());
	};

	for (const module of graph.keys()) if (!index.has(module)) visit(module);
	return cycles;
}
