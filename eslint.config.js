import svelte from 'eslint-plugin-svelte';
import ts from 'typescript-eslint';

// A literal U+FEFF is invisible in every editor and in every diff viewer, and
// it has slipped into source three times — twice caught only by a deliberate
// byte-scan. The syslog format's BOM (RFC 5424 §6.4) is the one place the
// codebase needs the character at all, and the rule there is to write the
// escape `\ufeff` rather than the character itself. This turns the fourth
// occurrence into a failed lint instead of a fourth catch, or a miss.
//
// The scan is over the raw file text rather than over string literals, so it
// catches the character wherever it lands: a string, a template literal, a
// comment, JSON-ish fixture text, or Svelte markup. An escape sequence in
// source is six ASCII characters and is not matched.
const local = {
	rules: {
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

						// ESLint strips a leading BOM before parsing and reports it
						// only through this flag, so the file-initial case cannot be
						// found by scanning the text.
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
			'local/no-literal-bom': 'error'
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
			// Every page URL is locale-prefixed and built by `localizePath()`.
			// `/de/documents` is not a route id — `reroute` strips the prefix
			// before SvelteKit matches — so `resolve()` cannot express these
			// hrefs. Programmatic navigation is still checked.
			'svelte/no-navigation-without-resolve': ['error', { ignoreLinks: true }]
		}
	}
);
