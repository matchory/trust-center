import type { AnyOperation } from './define';

const operations = new Map<string, AnyOperation>();

export function registerOperation(op: AnyOperation): void {
	if (operations.has(op.name)) throw new Error(`operation ${op.name} is already registered`);
	operations.set(op.name, op);
}

const product = new Set<string>();

/**
 * Replaces the set registered before: a hot reload runs `ops/index.ts` again while this module
 * keeps its map, and registering one by one would throw.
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
