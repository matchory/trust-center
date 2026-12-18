/**
 * The bound on a form body from someone with no staff session (red-team F-26):
 * `URLSearchParams` is quadratic in value-less fields, so a megabyte of `a&a&…`
 * blocks the event loop for seconds.
 */
export const FORM_BODY_MAX_BYTES = 64 * 1024;
export const FORM_FIELDS_MAX = 1000;

const URLENCODED = 'application/x-www-form-urlencoded';
const MULTIPART = 'multipart/form-data';
const AMPERSAND = 0x26;

/** True for a form body past the bound. Reads a clone; counts bytes whatever Content-Length says. */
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
			// Not awaited: a tee branch's cancel settles only once the other is
			// cancelled too, and the request's own never is.
			void reader.cancel();
			return true;
		}
	}
}
