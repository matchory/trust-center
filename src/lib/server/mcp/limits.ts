/**
 * The largest request body `/mcp` accepts, sized so an agent can upload a file
 * at the console's ceiling. A file travels as base64 inside a JSON-RPC call:
 * four characters per three bytes, plus the envelope (method, ids, filename,
 * dates), which the 64 KiB covers many times over. The transport's own default
 * is 4 MiB, which would answer 413 to a PDF the console takes.
 */
export function mcpMaxBodyBytes(maxUploadBytes: number): number {
	return Math.ceil(maxUploadBytes / 3) * 4 + 64 * 1024;
}
