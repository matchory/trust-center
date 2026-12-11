/**
 * The largest request body `/mcp` accepts, sized so an agent can upload a file
 * at the console's ceiling. A file travels as base64 inside a JSON-RPC call:
 * four characters per three bytes, plus 1 MiB for the envelope and for a client
 * that escapes `/` as `\/` (about 1.6% more). Never below the transport's own
 * 4 MiB default, so a small ceiling does not shrink every other call.
 */
export function mcpMaxBodyBytes(maxUploadBytes: number): number {
	return Math.max(4 * 1024 * 1024, Math.ceil(maxUploadBytes / 3) * 4 + 1024 * 1024);
}
