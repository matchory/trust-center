import template from '../../../error.html?raw';

const ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;'
};

/**
 * The answer SvelteKit gives an error thrown in `handle` (`src/error.html`, or
 * the JSON body a page's data request expects), built here instead so that it
 * can carry `no-store`: a thrown error goes out without the directives `handle`
 * adds after `resolve`.
 */
export function staticErrorResponse(status: number, message: string, json: boolean): Response {
	const headers = { 'cache-control': 'no-store' };
	if (json) return Response.json({ message }, { status, headers });
	// Function replacements, so a `$&` or `$1` in a message is never read as a
	// replacement pattern.
	const body = template
		.replaceAll('%sveltekit.status%', () => String(status))
		.replace('%sveltekit.error.message%', () => message.replace(/[&<>"']/g, (c) => ESCAPES[c]!));
	return new Response(body, {
		status,
		headers: { ...headers, 'content-type': 'text/html; charset=utf-8' }
	});
}
