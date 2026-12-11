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

export function getOperation(name: string): AnyOperation | undefined {
	return operations.get(name);
}

export function listOperations(): AnyOperation[] {
	return [...operations.values()];
}
