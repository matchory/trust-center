import type { RequestEvent } from '@sveltejs/kit';

/** Everything the modules under test do not read is left off, so a new read fails loudly. */
export function fakeRequestEvent<Params extends Partial<Record<string, string>>>(input: {
	params: Params;
	locals?: Partial<App.Locals>;
	headers?: Record<string, string>;
	clientAddress?: string | null;
	url?: string;
	setHeaders?: (headers: Record<string, string>) => void;
}): RequestEvent<Params> {
	const url = new URL(input.url ?? 'https://trust.example.com/');

	return {
		params: input.params,
		url,
		request: new Request(url, { headers: input.headers ?? {} }),
		locals: (input.locals ?? {}) as App.Locals,
		setHeaders: input.setHeaders ?? (() => {}),
		depends: () => {},
		route: { id: '/' },
		// SvelteKit throws here when ADDRESS_HEADER is misconfigured.
		getClientAddress: () => {
			if (input.clientAddress === null) throw new Error('address unavailable');
			return input.clientAddress ?? '203.0.113.7';
		}
	} as unknown as RequestEvent<Params>;
}
