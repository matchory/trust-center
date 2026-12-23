import type { Attributes } from '@opentelemetry/api';

/** Must never take the URL: query strings here hold magic-link and subscription tokens. */
export function requestAttributes(input: {
	method: string;
	routeId: string | null;
	status: number;
}): Attributes {
	return {
		'http.request.method': input.method,
		'http.response.status_code': input.status,
		// Omitted rather than the raw path, or a scanner would mint one attribute value per probe.
		...(input.routeId === null ? {} : { 'http.route': input.routeId })
	};
}

export function requestSpanName(method: string, routeId: string | null): string {
	return `${method} ${routeId ?? 'unmatched'}`;
}
