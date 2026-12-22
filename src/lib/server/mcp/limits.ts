/**
 * Base64 is four characters per three bytes; 1 MiB covers the envelope and clients that escape `/`.
 * Never below the transport's own 4 MiB default.
 */
export function mcpMaxBodyBytes(maxUploadBytes: number): number {
	return Math.max(4 * 1024 * 1024, Math.ceil(maxUploadBytes / 3) * 4 + 1024 * 1024);
}
