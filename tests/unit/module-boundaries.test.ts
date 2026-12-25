import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import ts from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { BOUNDARIES, moduleBoundaries } from '../../tools/eslint/module-boundaries.js';
import { readModuleGraph } from '../helpers/module-graph';

function reports(filename: string, code: string): number {
	const messages = new Linter({ cwd: '/repo' }).verify(
		code,
		{
			files: ['**/*.ts'],
			languageOptions: { parser: ts.parser as Linter.Parser },
			plugins: { local: { rules: { 'module-boundaries': moduleBoundaries } } },
			rules: { 'local/module-boundaries': 'error' }
		},
		`/repo/${filename}`
	);
	expect(messages.filter((message) => message.fatal)).toEqual([]);
	return messages.length;
}

describe('module boundaries', () => {
	it.each([
		['src/lib/server/content/a.ts', "import { x } from '../ops/run';"],
		['src/lib/server/content/a.ts', "import { x } from '#lib/server/admin/actions.ts';"],
		['src/lib/server/access/a.ts', "import { x } from '../ops/content/shared';"],
		['src/lib/server/audit/index.ts', "import '../mcp/server';"],
		['src/lib/server/db/schema/a.ts', "export { x } from '../../rest/bindings';"],
		['src/lib/server/delivery/a.ts', "const x = await import('../jobs');"],
		['src/lib/server/nda/a.ts', "export * from '../rest/bindings';"],
		['src/lib/server/auth/a.ts', "import { x } from '../scim/groups';"],
		['src/lib/admin/a.ts', "import { x } from '../../routes/+page.server';"],
		['src/lib/admin/a.ts', "import { x } from '#lib/server/config.ts';"],
		['src/lib/server/content/a.ts', "import { type X, y } from '../ops/run';"]
	])('refuses in %s: %s', (file, code) => {
		expect(reports(file, code)).toBe(1);
	});

	it.each([
		['src/lib/server/content/a.ts', "import type { X } from '../admin/actions';"],
		['src/lib/server/content/a.ts', "import { type X } from '../admin/actions';"],
		['src/lib/admin/a.ts', "export type { X } from '#lib/server/config.ts';"],
		['src/lib/server/content/a.ts', "import { x } from '../audit';"],
		['src/lib/server/ops/a.ts', "import { x } from '../content/controls';"],
		['src/lib/server/rest/a.ts', "import { x } from '../mcp/tools';"],
		['src/routes/a.ts', "import { x } from '#lib/server/scim/groups.ts';"]
	])('allows in %s: %s', (file, code) => {
		expect(reports(file, code)).toBe(0);
	});

	it('every exception is still needed', () => {
		const graph = readModuleGraph(fileURLToPath(new URL('../..', import.meta.url)));
		const unneeded = BOUNDARIES.flatMap(({ to, except }) =>
			(except ?? []).filter((file) => !graph.get(file)?.some((target) => to.test(target)))
		);

		expect(unneeded).toEqual([]);
	});
});
