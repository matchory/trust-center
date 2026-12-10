import { describe, expect, it } from 'vitest';
import { mcpMaxBodyBytes } from '../../src/lib/server/mcp/limits';

describe('mcpMaxBodyBytes', () => {
	it('covers base64 of the ceiling', () => {
		const ceiling = 25 * 1024 * 1024;
		const base64Length = 4 * Math.ceil(ceiling / 3);
		// A JSON-RPC call around the file is a few hundred bytes; 1 KiB is generous.
		expect(mcpMaxBodyBytes(ceiling)).toBeGreaterThanOrEqual(base64Length + 1024);
	});

	it('is the transport default or more for the smallest ceiling', () => {
		expect(mcpMaxBodyBytes(1024 * 1024)).toBeGreaterThan(1024 * 1024 * 1.33);
	});
});
