import { posix } from 'node:path';

const server = (/** @type {string[]} */ ...names) =>
	new RegExp(`^src/lib/server/(${names.join('|')})(/|\\.ts$|$)`);

export const BOUNDARIES = [
	{
		from: server('content', 'access', 'audit', 'db', 'delivery'),
		to: server('ops', 'mcp', 'rest', 'admin', 'scim', 'jobs'),
		except: ['src/lib/server/access/groups.ts'],
		message: 'Operations, transports and jobs call this layer, never the reverse.'
	},
	{
		from: /^src\/lib\//,
		to: /^src\/routes\//,
		message: 'Move what a route shares into src/lib.'
	},
	{
		from: /^src\/lib\/(?!server\/)/,
		to: /^src\/lib\/server\//,
		message: 'Browser code may import only types from the server.'
	},
	{
		from: /^src\/lib\/server\/(?!mcp\/|rest\/)/,
		to: server('mcp', 'rest'),
		message: 'Nothing below a transport calls it.'
	},
	{
		from: /^src\/lib\/server\/(?!scim\/)/,
		to: server('scim'),
		message: 'SCIM is reached only through its routes.'
	}
];

/**
 * @param {string} file
 * @param {string} specifier
 */
function targetOf(file, specifier) {
	if (specifier.startsWith('.')) return posix.join(posix.dirname(file), specifier);
	return /^[#$]lib\//.test(specifier) ? `src/lib/${specifier.slice(5)}` : null;
}

const onlyTypes = (/** @type {any} */ node) =>
	node.importKind === 'type' ||
	node.exportKind === 'type' ||
	(node.specifiers?.length > 0 &&
		node.specifiers.every(
			(/** @type {any} */ specifier) =>
				specifier.importKind === 'type' || specifier.exportKind === 'type'
		));

/** @type {import('eslint').Rule.RuleModule} */
export const moduleBoundaries = {
	meta: {
		type: 'problem',
		docs: { description: 'Keep a layer from importing the layers above it at run time' },
		schema: []
	},
	create(context) {
		const file = posix.relative(context.cwd, context.filename);
		const rules = BOUNDARIES.filter(
			({ from, except }) => from.test(file) && !except?.includes(file)
		);
		if (rules.length === 0) return {};

		const check = (/** @type {any} */ node) => {
			if (typeof node.source?.value !== 'string' || onlyTypes(node)) return;
			const target = targetOf(file, node.source.value);
			const broken = target && rules.find(({ to }) => to.test(target));
			if (broken) context.report({ node: node.source, message: broken.message });
		};

		return {
			ImportDeclaration: check,
			ImportExpression: check,
			ExportNamedDeclaration: check,
			ExportAllDeclaration: check
		};
	}
};
