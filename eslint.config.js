import svelte from 'eslint-plugin-svelte';
import ts from 'typescript-eslint';
import { moduleBoundaries } from './tools/eslint/module-boundaries.js';

// A literal U+FEFF is invisible in editors and diffs.
const local = {
	rules: {
		'module-boundaries': moduleBoundaries,
		'no-literal-bom': {
			meta: {
				type: 'problem',
				docs: { description: 'Disallow a literal U+FEFF; write the escape \\ufeff instead' },
				schema: []
			},
			create(context) {
				const message =
					'Literal U+FEFF. Write the escape \\ufeff instead — the character is invisible in every editor and diff viewer.';

				return {
					Program() {
						const source = context.sourceCode;

						// ESLint strips a leading BOM before parsing and reports it only through this flag.
						if (source.hasBOM) {
							context.report({ loc: { line: 1, column: 0 }, message });
						}

						const text = source.getText();

						for (let at = text.indexOf('\ufeff'); at !== -1; at = text.indexOf('\ufeff', at + 1)) {
							context.report({ loc: source.getLocFromIndex(at), message });
						}
					}
				};
			}
		}
	}
};

export default ts.config(
	{
		ignores: ['.svelte-kit/**', 'build/**', 'src/lib/paraglide/**']
	},
	...ts.configs.recommended,
	...svelte.configs.recommended,
	...svelte.configs.prettier,
	{
		plugins: { local },
		rules: {
			'local/module-boundaries': 'error',
			'local/no-literal-bom': 'error',
			'@typescript-eslint/no-restricted-imports': [
				'error',
				{
					paths: [
						{
							name: '@lucide/svelte',
							allowTypeImports: true,
							message:
								"Import each icon from '@lucide/svelte/icons/<name>': the dev server ships the whole set for this one."
						}
					]
				}
			]
		}
	},
	{
		// Caught here as well as by the runners under CI, so a focused case never
		// reaches a commit. A selector rather than a plugin: every runner here
		// spells focus as a call through `.only` (`test.only`, `test.describe.only`).
		files: ['tests/**/*.ts'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector: "CallExpression > MemberExpression.callee[property.name='only']",
					message: 'A focused test runs alone, and the suite passes with it.'
				}
			]
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts'],
		languageOptions: {
			parserOptions: {
				parser: ts.parser,
				extraFileExtensions: ['.svelte']
			}
		},
		rules: {
			// `reroute` strips the locale, so `/de/documents` is no route id and `resolve()` cannot
			// express it.
			'svelte/no-navigation-without-resolve': ['error', { ignoreLinks: true }]
		}
	}
);
