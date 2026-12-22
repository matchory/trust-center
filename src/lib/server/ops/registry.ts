import type { AnyOperation } from './define';

const operations = new Map<string, AnyOperation>();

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
