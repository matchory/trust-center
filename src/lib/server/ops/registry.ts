import type { Operation } from './define';

const operations = new Map<string, Operation>();

/**
 * One operation per name: the name is the MCP tool and the JSON API route, so
 * a second definition under it would make which one runs depend on import
 * order.
 */
export function registerOperation(op: Operation): void {
	if (operations.has(op.name)) throw new Error(`operation ${op.name} is already registered`);
	operations.set(op.name, op);
}

export function getOperation(name: string): Operation | undefined {
	return operations.get(name);
}

export function listOperations(): Operation[] {
	return [...operations.values()];
}
