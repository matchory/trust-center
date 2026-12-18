/**
 * The bound on a form body from someone with no staff session, checked before
 * anything parses it (red-team F-26).
 *
 * The runtime parses an urlencoded body with `URLSearchParams`, whose time is
 * quadratic in the number of fields written without `=`, on the one event
 * loop: a megabyte of `a&a&…` held every other request for seconds, and the
 * 40 MB `BODY_SIZE_LIMIT` uploads need would have held it for minutes. Every
 * form a person without a staff session sends is a few kilobytes, a token
 * request a few hundred bytes with an assertion of at most 8 KiB
 * (`MAX_ASSERTION_LENGTH`), so both the size and the field count are bounded
 * well above that and far below where the parse costs anything.
 *
 * Multipart is bounded by size only: its fields are counted by boundary, and
 * the size already caps how many fit.
 */
export const FORM_BODY_MAX_BYTES = 64 * 1024;
export const FORM_FIELDS_MAX = 1000;

const URLENCODED = 'application/x-www-form-urlencoded';
const MULTIPART = 'multipart/form-data';
const AMPERSAND = 0x26;

/**
 * True for a form body past the bound. Reads a copy of the request, so the
 * route still reads the body it was sent; a body past the size is not read
 * further than the bound. Content-Length only refuses early: a missing or
 * lying one must not let a larger body through, so the bytes are counted too.
 */
export async function formBodyTooLarge(request: Request): Promise<boolean> {
	const type = request.headers.get('content-type')?.split(';', 1)[0]!.trim().toLowerCase();
	if (type !== URLENCODED && type !== MULTIPART) return false;
	if (!request.body) return false;

	const declared = Number(request.headers.get('content-length'));
	if (Number.isFinite(declared) && declared > FORM_BODY_MAX_BYTES) return true;

	const reader = request.clone().body!.getReader();
	let total = 0;
	let fields = 1;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return false;
		total += value.byteLength;
		if (type === URLENCODED) {
			for (const byte of value) if (byte === AMPERSAND) fields++;
		}
		if (total > FORM_BODY_MAX_BYTES || fields > FORM_FIELDS_MAX) {
			// Not awaited: a branch of a tee settles its cancel only once the
			// other branch is cancelled too, and the request's own branch never
			// is. Nothing reads further, so nothing more is pulled.
			void reader.cancel();
			return true;
		}
	}
}
