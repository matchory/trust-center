/** `Bearer <credential>`, scheme case-insensitive, exactly one space, one token. */
export function bearerToken(header: string | null): string | null {
	return /^Bearer ([^ ]+)$/i.exec(header ?? '')?.[1] ?? null;
}
