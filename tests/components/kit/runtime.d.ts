declare module 'kit-runtime/client' {
	import type { Component } from 'svelte';
	import type { Reroute } from '@sveltejs/kit/hooks';

	export type PageNode = () => Promise<{ component: Component<never> }>;

	export function start(
		app: {
			nodes: PageNode[];
			server_loads: number[];
			dictionary: Record<string, [leaf: number]>;
			matchers: Record<string, never>;
			hooks: {
				reroute: Reroute;
				handleError: (caught: { kind: string; error: unknown }) => void;
				transport: Record<string, never>;
			};
			decoders: Record<string, never>;
			encoders: Record<string, never>;
			decode: (type: string, value: unknown) => unknown;
			hash: boolean;
			get_error_template: () => Promise<() => string>;
		},
		target: HTMLElement
	): Promise<void>;
}

declare module 'kit-runtime/transport' {
	export function stringify(data: unknown): string;
}
