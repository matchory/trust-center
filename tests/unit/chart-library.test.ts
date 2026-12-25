import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { readModuleGraph, runtimeImports, scriptOf } from '../helpers/module-graph';

const root = fileURLToPath(new URL('../..', import.meta.url));

it('one module imports the chart package, and only the loader imports that module', () => {
	const graph = readModuleGraph(root);
	const importers = [...graph.keys()].filter((file) =>
		runtimeImports(scriptOf(join(root, file))).some((name) => /^layerchart(\/|$)/.test(name))
	);
	expect(importers).toEqual(['src/lib/components/charts/layerchart.ts']);

	const loaders = [...graph].filter(([, targets]) => targets.includes(importers[0]!));
	expect(loaders.map(([file]) => file)).toEqual(['src/lib/components/charts/library.svelte.ts']);
});
