import { beforeAll, describe, expect, it, vi } from 'vitest';
import { applyHandleEnv, fakeEvent } from '../helpers/hooks';

/**
 * A form body from someone with no staff session is bounded before anything
 * parses it (red-team F-26): the runtime's urlencoded parser takes time
 * quadratic in the number of value-less fields, and one request of a megabyte
 * held the event loop for seconds. Staff upload routes and the JSON API keep
 * their own, larger limits.
 */
vi.mock('../../src/lib/server/auth/session', async (original) => ({
	...(await original<typeof import('../../src/lib/server/auth/session')>()),
	validateStaffSession: vi.fn(async (_db: unknown, token: string) =>
		token === 'admin'
			? {
					user: { id: 'admin-id', email: 'admin@example.com', name: 'admin', role: 'admin' },
					expiresAt: new Date(Date.now() + 60_000)
				}
			: null
	)
}));

// Agents on, so the token endpoint and the JSON API reach the hook's checks
// rather than the agent gate's 404.
beforeAll(() => {
	applyHandleEnv();
	process.env.MCP_ENABLED = 'true';
	process.env.API_ENABLED = 'true';
});

const SELF = 'https://trust.example.com';
const URLENCODED = 'application/x-www-form-urlencoded';

async function loadHandle() {
	return (await import('../../src/hooks.server')).handle;
}

function post(
	pathname: string,
	routeId: string,
	body: BodyInit,
	headers: Record<string, string>,
	staffToken?: string
) {
	const event = fakeEvent(pathname, '', routeId);
	return {
		...event,
		request: new Request(`${SELF}${pathname}`, {
			method: 'POST',
			headers: { origin: SELF, ...headers },
			body,
			duplex: 'half'
		} as RequestInit),
		cookies: {
			get: (name: string) => (name === '__Host-tc_staff_session' ? staffToken : undefined),
			delete: vi.fn()
		}
	} as unknown as typeof event;
}

/** A route that parses the form, as every form route does first. */
function parsingRoute() {
	return vi.fn(async (event: { request: Request }) => {
		const form = await event.request.formData();
		return new Response(String(form.get('grant_type') ?? form.get('email')));
	});
}

const VALUELESS = 'grant_type=x&' + 'a&'.repeat(512 * 1024);

function chunked(text: string): ReadableStream<Uint8Array> {
	const bytes = new TextEncoder().encode(text);
	let offset = 0;
	return new ReadableStream({
		pull(controller) {
			if (offset >= bytes.byteLength) return controller.close();
			controller.enqueue(bytes.subarray(offset, offset + 16 * 1024));
			offset += 16 * 1024;
		}
	});
}

describe('handle: anonymous form bodies', () => {
	it.each([
		['/oauth/token', '/oauth/token'],
		['/de/subscribe', '/(portal)/subscribe']
	])('refuses a megabyte of value-less fields to %s with 413, unparsed', async (path, id) => {
		const handle = await loadHandle();
		const resolve = parsingRoute();

		const response = await handle({
			event: post(path, id, VALUELESS, { 'content-type': URLENCODED }),
			resolve
		});

		expect(response.status).toBe(413);
		expect(resolve).not.toHaveBeenCalled();
	});

	// Content-Length is only a hint: a chunked body declares none.
	it('counts what arrives when no length is declared', async () => {
		const handle = await loadHandle();
		const resolve = parsingRoute();

		const response = await handle({
			event: post('/oauth/token', '/oauth/token', chunked(VALUELESS), {
				'content-type': URLENCODED
			}),
			resolve
		});

		expect(response.status).toBe(413);
		expect(resolve).not.toHaveBeenCalled();
	});

	// Small in bytes and still many fields: the count is bounded on its own.
	it('refuses a small body of too many fields', async () => {
		const handle = await loadHandle();
		const resolve = parsingRoute();

		const response = await handle({
			event: post('/oauth/token', '/oauth/token', 'grant_type=x' + '&a'.repeat(5000), {
				'content-type': URLENCODED
			}),
			resolve
		});

		expect(response.status).toBe(413);
		expect(resolve).not.toHaveBeenCalled();
	});

	it('refuses a multipart body past the bound', async () => {
		const handle = await loadHandle();
		const form = new FormData();
		form.set('email', 'x'.repeat(256 * 1024));
		const request = new Request(SELF, { method: 'POST', body: form });

		const response = await handle({
			event: post('/de/subscribe', '/(portal)/subscribe', await request.arrayBuffer(), {
				'content-type': request.headers.get('content-type')!
			}),
			resolve: parsingRoute()
		});

		expect(response.status).toBe(413);
	});

	// The check reads a copy: the route still parses the body it was sent.
	it('lets an ordinary form through, readable by the route', async () => {
		const handle = await loadHandle();
		const resolve = parsingRoute();

		const response = await handle({
			event: post('/de/subscribe', '/(portal)/subscribe', 'email=someone%40example.com', {
				'content-type': URLENCODED
			}),
			resolve
		});

		expect(resolve).toHaveBeenCalledOnce();
		expect(await response.text()).toBe('someone@example.com');
	});

	// The JSON API authenticates before it reads a body, and bounds an upload
	// by MAX_UPLOAD_MB itself.
	it('leaves a JSON API upload to the API', async () => {
		const handle = await loadHandle();
		const resolve = vi.fn(async () => new Response(null, { status: 201 }));
		const form = new FormData();
		form.set('file', new Blob([new Uint8Array(256 * 1024)]), 'big.pdf');
		const request = new Request(SELF, { method: 'POST', body: form });

		await handle({
			event: post('/api/v2/documents/x/files', '/api/v2/[...path]', await request.arrayBuffer(), {
				'content-type': request.headers.get('content-type')!,
				authorization: 'Bearer x'
			}),
			resolve
		});

		expect(resolve).toHaveBeenCalledOnce();
	});

	// A staff upload is bounded by MAX_UPLOAD_MB and BODY_SIZE_LIMIT, not here.
	it('leaves a staff member’s upload to the route', async () => {
		const handle = await loadHandle();
		const resolve = vi.fn(async () => new Response(null, { status: 200 }));
		const form = new FormData();
		form.set('file', new Blob([new Uint8Array(256 * 1024)]), 'big.pdf');
		const request = new Request(SELF, { method: 'POST', body: form });

		await handle({
			event: post(
				'/de/admin/documents/x',
				'/(admin)/admin/documents/[id=uuid]',
				await request.arrayBuffer(),
				{ 'content-type': request.headers.get('content-type')! },
				'admin'
			),
			resolve
		});

		expect(resolve).toHaveBeenCalledOnce();
	});
});
