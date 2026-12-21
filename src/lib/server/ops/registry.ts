import type { AnyOperation } from './define';

const operations = new Map<string, AnyOperation>();

/**
 * One operation per name: the name is the MCP tool and the JSON API route, so
 * a second definition under it would make which one runs depend on import
 * order.
 */
export function registerOperation(op: AnyOperation): void {
	if (operations.has(op.name)) throw new Error(`operation ${op.name} is already registered`);
	operations.set(op.name, op);
}

/** The names `registerOperations` put in, so a second call knows what is its own. */
const product = new Set<string>();

/**
 * The product's whole set, replacing the one registered before. The dev
 * server re-evaluates `ops/index.ts` on a hot reload while this module keeps
 * its map, and registering one by one then refused the second evaluation, so
 * every request answered 500 until a restart. Only the product's own names
 * are replaced: a duplicate inside the set, or one that collides with an
 * operation registered on its own (the tests' fixtures), still throws.
 */
export function registerOperations(ops: readonly AnyOperation[]): void {
	for (const name of product) operations.delete(name);
	product.clear();
	for (const op of ops) {
		registerOperation(op);
		product.add(op.name);
	}
}

export function getOperation(name: string): AnyOperation | undefined {
	return operations.get(name);
}

export function listOperations(): AnyOperation[] {
	return [...operations.values()];
}
