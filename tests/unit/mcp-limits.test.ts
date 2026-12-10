import { describe, expect, it } from 'vitest';
import { mcpMaxBodyBytes } from '../../src/lib/server/mcp/limits';

describe('mcpMaxBodyBytes', () => {
	it('covers base64 of the ceiling plus 1 MiB', () => {
		const ceiling = 25 * 1024 * 1024;
		const base64Length = 4 * Math.ceil(ceiling / 3);
		expect(mcpMaxBodyBytes(ceiling)).toBeGreaterThanOrEqual(base64Length + 1024 * 1024);
		// The shipped BODY_SIZE_LIMIT must admit it.
		expect(mcpMaxBodyBytes(ceiling)).toBeLessThanOrEqual(40 * 1024 * 1024);
	});

	it("never below the transport's 4 MiB default", () => {
		expect(mcpMaxBodyBytes(1024 * 1024)).toBe(4 * 1024 * 1024);
	});
});
