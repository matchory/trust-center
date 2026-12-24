export const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' };

/** RFC 6749 §5.2. No description, so the answer never says which client ids exist. */
export function invalidClient(authorization: string | null): Response {
	const usedBasic = authorization !== null && /^basic /i.test(authorization);
	return Response.json(
		{ error: 'invalid_client' },
		{
			status: 401,
			headers: {
				...NO_STORE,
				...(usedBasic ? { 'www-authenticate': 'Basic realm="trust-center"' } : {})
			}
		}
	);
}
