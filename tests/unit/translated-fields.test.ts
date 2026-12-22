import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

// Every translated field the console draws (`name="title.{locale}"`) carries a
// `maxlength`, so the browser stops where the operation would refuse. Read from
// the source, so a field added later is held to it without a test of its own.
const ROOTS = ['src/routes/(admin)', 'src/lib/components/admin'];

type Node = { type?: string; name?: string; attributes?: Attribute[] } & Record<string, unknown>;
type Attribute = { type: string; name?: string; value?: unknown };

/** `title.{locale}`: a field, a dot, then the language the text is in. */
function translatedName(attribute: Attribute, source: string): string | null {
	if (attribute.name !== 'name' || !Array.isArray(attribute.value)) return null;
	const parts = attribute.value as { type: string; start: number; end: number }[];
	const text = parts.map((part) => source.slice(part.start, part.end)).join('');
	return /\.\{(locale|code|data\.defaultLocale)\}$/.test(text) ? text : null;
}

function* walk(value: unknown): Generator<Node> {
	if (Array.isArray(value)) {
		for (const item of value) yield* walk(item);
	} else if (value && typeof value === 'object') {
		if ('type' in value) yield value as Node;
		for (const child of Object.values(value)) yield* walk(child);
	}
}

const fields = ROOTS.flatMap((root) =>
	readdirSync(root, { recursive: true, encoding: 'utf8' })
		.filter((file) => file.endsWith('.svelte'))
		.flatMap((file) => {
			const path = join(root, file);
			const source = readFileSync(path, 'utf8');
			const ast = parse(source, { modern: true });
			return [...walk(ast.fragment)].flatMap((node) => {
				const attributes = Array.isArray(node.attributes) ? node.attributes : [];
				const name = attributes
					.map((attribute) => translatedName(attribute, source))
					.find((found) => found !== null);
				// The rich-text editor's field is hidden and written by script: nobody
				// types into it, so a `maxlength` there would stop nobody.
				if (!name || node.name === 'MarkdownEditor') return [];
				return [
					{ field: `${path} ${name}`, bounded: attributes.some((a) => a.name === 'maxlength') }
				];
			});
		})
);

describe('translated fields in the console', () => {
	it('are found', () => {
		expect(fields.length).toBeGreaterThan(20);
	});

	it('all stop at a bound', () => {
		expect(fields.filter((field) => !field.bounded).map((field) => field.field)).toEqual([]);
	});
});
