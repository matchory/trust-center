import { goto } from '$app/navigation';
import { start, type PageNode } from 'kit-runtime/client';
import { stringify } from 'kit-runtime/transport';
import type { Component } from 'svelte';
import { vi } from 'vitest';
import { reroute } from '../../../src/hooks';
import Elsewhere from './Elsewhere.svelte';
import ErrorPage from './ErrorPage.svelte';
import Layout from './Layout.svelte';

export type Answer = { status: number; data: object } | { redirect: string } | Response | 'lost';

export interface SitePage {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	component: Component<any>;
	load: (request: { url: URL; id: string }) => object;
	actions?: Record<string, (form: FormData, id: string) => Answer | void>;
}

export interface Post {
	action: string;
	fields: Record<string, string[]>;
}

const BLANK = '/en/elsewhere';

// An address with its language is no route id, so `resolve()` cannot express it.
// eslint-disable-next-line svelte/no-navigation-without-resolve
const open = (path: string) => goto(path);

let site: Record<string, SitePage> | null = null;
let holds: { request: string; released: Promise<void>; release: () => void }[] = [];

/** What the pages have posted since the last `visit`, in the order it arrived. */
export const posts: Post[] = [];

/** Every load asked for since the last `visit`. */
export const loads: string[] = [];

/**
 * Starts Kit's own client, with its router and `enhance`, on `pages` by route id. Once per file.
 * Only the server is made up, so what no test here can show is the server's HTML, a page before it
 * has started, the hook, the CSP and what the real loads and actions answer.
 */
export async function openSite(pages: Record<string, SitePage>) {
	const elsewhere = { component: Elsewhere, load: () => ({}) };
	// Without a page there, following the redirect to sign in would end the test run.
	site = { ...pages, '/elsewhere': elsewhere, '/auth/sso/login': elsewhere };
	// Kit warns about its own replacement of this method.
	History.prototype.replaceState.call(history, history.state, '', BLANK);
	answerRequests();

	const target = document.createElement('div');
	document.body.append(target);
	const node =
		(component: Component<never>): PageNode =>
		async () => ({ component });
	const routes = Object.entries(site);
	await start(
		{
			nodes: [node(Layout), node(ErrorPage), ...routes.map(([, page]) => node(page.component))],
			server_loads: [],
			// Below zero: the page has a load on the server.
			dictionary: Object.fromEntries(routes.map(([id], index) => [id, [~(index + 2)]])),
			matchers: {},
			hooks: {
				reroute,
				handleError: ({ kind, error }) => {
					if (kind === 'unknown') console.error(error);
				},
				transport: {}
			},
			decoders: {},
			encoders: {},
			decode: (_type, value) => value,
			hash: false,
			get_error_template: async () => () => ''
		},
		target
	);
}

/** Opens a page by its address without the language. */
export async function visit(path: string) {
	await open(`/en${path}`);
	posts.length = 0;
	loads.length = 0;
}

/** Requests to `request`, an action's name or `load`, wait until the returned function is called. */
export function hold(request: string) {
	let release = () => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	const entry = { request, released, release };
	holds.push(entry);
	return () => {
		holds = holds.filter((other) => other !== entry);
		release();
	};
}

/** Until the submit that is running has been answered and the page has reloaded. */
export const settled = () =>
	vi.waitUntil(() => !('submitting' in document.documentElement.dataset));

/** So that the next test meets no running save and no unsaved change. */
export async function closePage() {
	if (!site) return;
	for (const { release } of holds) release();
	holds = [];
	await settled();
	vi.spyOn(window, 'confirm').mockReturnValue(true);
	await open(BLANK);
}

async function held(request: string) {
	for (const { released } of holds.filter((hold) => hold.request === request)) await released;
}

function pageAt(pathname: string) {
	const path = pathname.replace(/^\/en/, '');
	for (const [route, page] of Object.entries(site!)) {
		const match = new RegExp(`^${route.replace('[id]', '([^/]+)')}$`).exec(path);
		if (match) return { page, id: match[1] ?? '' };
	}
	return null;
}

function answerRequests() {
	const real = window.fetch;
	window.fetch = (input, options) => {
		const url = new URL(input instanceof Request ? input.url : input, location.href);
		if (url.pathname.endsWith('/__data.json')) return answerLoad(url);
		if (options?.method === 'POST' && pageAt(url.pathname)) return answerPost(url, options);
		return real(input, options);
	};
}

async function answerLoad(url: URL) {
	const { page, id } = pageAt(url.pathname.replace(/\/__data\.json$/, ''))!;
	loads.push(url.pathname);
	await held('load');
	const data = JSON.parse(stringify(page.load({ url, id })));
	const uses = { params: ['id'], url: 1 };
	return new Response(
		`${JSON.stringify({ type: 'data', nodes: [null, { type: 'data', data, uses }] })}\n`
	);
}

async function answerPost(url: URL, { body }: RequestInit) {
	const { page, id } = pageAt(url.pathname)!;
	const action = [...url.searchParams.keys()][0]?.slice(1) ?? 'default';
	const form = new FormData();
	const fields: Post['fields'] = {};
	for (const [name, value] of body as FormData | URLSearchParams) {
		form.append(name, value);
		(fields[name] ??= []).push(String(value));
	}
	posts.push({ action, fields });
	await held(action);

	const answer = page.actions![action]!(form, id);
	const location = url.pathname;
	if (!answer) return Response.json({ type: 'success', status: 204, location });
	if (answer === 'lost') throw new TypeError('Failed to fetch');
	if (answer instanceof Response) return answer;
	if ('redirect' in answer) {
		return Response.json({ type: 'redirect', status: 303, location: answer.redirect });
	}
	const { status, data } = answer;
	return Response.json({ type: 'failure', status, location, data: stringify(data) }, { status });
}
