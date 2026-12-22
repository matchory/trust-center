import { error, isHttpError, isRedirect, redirect } from '@sveltejs/kit';
import type { Handle, HandleServerError, ServerInit } from '@sveltejs/kit/hooks';
import { AsyncLocalStorage } from 'node:async_hooks';
import { SpanKind } from '@opentelemetry/api';
import { sql } from 'drizzle-orm';
import { DrizzleQueryError } from 'drizzle-orm/errors';

import {
	SESSION_COOKIE,
	STAFF_COOKIE_OPTIONS,
	validateStaffSession
} from '#lib/server/auth/session.ts';
import { approverMayReach } from '#lib/server/auth/admin-routes.ts';
import { contributorMayReach } from '#lib/server/auth/contributor-routes.ts';
import { isStaffRole } from '#lib/server/auth/roles.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { agentRefused } from '#lib/server/http/agent-surface.ts';
import { agentCorsMethods, agentPreflight, applyAgentCors } from '#lib/server/http/cors.ts';
import { isCrossSiteFormRequest } from '#lib/server/http/csrf.ts';
import { staticErrorResponse } from '#lib/server/http/static-error.ts';
import { formBodyTooLarge } from '#lib/server/http/form-limit.ts';
import { waitForDatabase } from '#lib/server/db/wait.ts';
import { onShutdown } from '#lib/server/shutdown.ts';
import {
	REQUESTER_SESSION_COOKIE,
	requesterCookieOptions,
	validateRequesterSession
} from '#lib/server/identity/requester.ts';
import { COMPILED_LOCALES } from '#lib/i18n/compiled.ts';
import { classifyPath, localizePath, resolveLocale } from '#lib/i18n/locale.ts';
import { assertIsLocale, overwriteServerAsyncLocalStorage } from '#lib/paraglide/runtime.js';
import { isAdminRoute, parseTheme, THEME_COOKIE, themeAttribute } from '#lib/theme.ts';
import {
	activeTraceId,
	recordRequestDuration,
	requestAttributes,
	requestSpanName,
	withSpan
} from '#lib/server/telemetry/index.ts';

type Locale = ReturnType<typeof assertIsLocale>;

// Paraglide's `m.*()` message functions resolve their locale through this
// AsyncLocalStorage in an SSR context (see runtime.js `getLocale`). We own
// locale resolution ourselves, so rather than using `paraglideMiddleware` —
// which applies its own URL-strategy redirects — we populate the same storage
// directly, per request, so Paraglide's lookups agree with `locals.locale`.
const localeStorage = new AsyncLocalStorage<{ locale?: Locale }>();
overwriteServerAsyncLocalStorage(localeStorage);

/**
 * Fails the process on invalid configuration rather than letting every request
 * 500 with the same parse error. `getConfig()` is memoised, so this also warms
 * it before the first request.
 */
export const init: ServerInit = async () => {
	try {
		getConfig();
	} catch (cause) {
		console.error(cause instanceof Error ? cause.message : cause);
		process.exit(1);
	}

	// First of the network checks: a container's network can come up after the
	// process does, and once Postgres answers, the bucket's network is up too.
	// Without the wait the first refused connection exited, and the restart ran
	// the same race again — on a tailnet, as a new node every time.
	try {
		await waitForDatabase(() => getDb().execute(sql`select 1`));
	} catch (cause) {
		console.error(cause instanceof Error ? cause.message : cause);
		process.exit(1);
	}

	// Before telemetry and migrations, for the same reason as the config check
	// above: a bucket that cannot be written fails the deploy, not the first upload.
	const { storageS3 } = getConfig();
	if (storageS3) {
		const { getStorage, verifyStorage } = await import('#lib/server/storage/index.ts');
		try {
			await verifyStorage(getStorage(), storageS3.bucket);
		} catch (cause) {
			console.error(cause instanceof Error ? cause.message : cause);
			process.exit(1);
		}
	}

	// Before migrations, so a slow migration is itself a span — which is the
	// observation an operator wants when a deploy is slow to come up.
	//
	// This dynamic import is *not* what keeps `pnpm build` working with an empty
	// environment, unlike the migrator's below: this file already imports the
	// same barrel statically for `handle`, so the module is in the graph either
	// way. What protects the build is inside `startTelemetry` — the SDK packages
	// are behind an `await Promise.all([import(…)])` that only runs when an
	// endpoint is configured. Do not turn those into static imports in
	// provider.ts on the strength of this line.
	const { startTelemetry, shutdownTelemetry } = await import('#lib/server/telemetry/index.ts');
	await startTelemetry(getConfig().telemetry);

	// adapter-node already handles SIGTERM and SIGINT and emits this once the
	// server has stopped accepting connections, so we add no signal handler of
	// our own and cannot fight the adapter's shutdown ordering.
	onShutdown('telemetry', () => {
		// A final flush failing — the collector being unreachable mid-deploy is
		// the ordinary case, not an exotic one — must not become an unhandled
		// rejection during teardown: under Node's default mode that can abort
		// the very shutdown sequence this handler exists to make graceful.
		void shutdownTelemetry().catch((cause) => {
			console.error(
				JSON.stringify({
					level: 'error',
					scope: 'telemetry',
					message: cause instanceof Error ? cause.message : String(cause)
				})
			);
		});
	});

	// Default on, because the single-container deployment this ships for has
	// nowhere else to run them. Operators running more than one replica set
	// RUN_MIGRATIONS=false and run a one-off migration job instead — two
	// replicas racing the same migration is a real failure mode, and there is
	// no advisory lock around drizzle's migrator to prevent it.
	if (process.env.RUN_MIGRATIONS !== 'false') {
		const { migrate } = await import('drizzle-orm/postgres-js/migrator');
		// The span telemetry is started ahead of migrations for: a deploy that is
		// slow to come up is either a slow migration or something else, and this
		// is what tells the operator which.
		await withSpan('database migrate', {}, () =>
			migrate(getDb(), { migrationsFolder: './drizzle' })
		);

		// A database loaded from a dump or moved to another server keeps ids
		// `/api/v2/activity` cannot read, and the command that repairs them is
		// the operator's to run (docs/self-hosting.md §6). Said here, at the
		// start that follows the restore, and not an exit: the reader refuses on
		// its own while this holds, and nothing else the application serves
		// depends on it. Inside this branch because without the migrations the
		// table may not exist yet; the reader asks for itself on first use
		// either way.
		const { activityIdsFit } = await import('#lib/server/api/activity.ts');
		if (!(await activityIdsFit(getDb()))) {
			console.error(
				JSON.stringify({
					level: 'error',
					scope: 'activity',
					message:
						'the activity ids do not fit this database server, which was restored from a dump or moved: /api/v2/activity answers 503 until an operator runs `docker compose run --rm app tools/rebuild-activity-ids.js` (docs/self-hosting.md §6)'
				})
			);
		}
	}

	// After migrations, so no job queries a table that does not exist yet.
	// RUN_JOBS=false belongs to operators running a separate worker; the default
	// single-container deployment has nowhere else to run them. Imported
	// dynamically so `pnpm build` still needs neither config nor a database.
	if (process.env.RUN_JOBS !== 'false') {
		const { startJobRunner, stopJobRunner } = await import('#lib/server/jobs/index.ts');
		startJobRunner();

		// `stopJobRunner` has been exported and called from nowhere since Phase 1
		// (spec §3.4). The shutdown seam above is what it was waiting for: the
		// timers are `unref()`ed, so they never held the process open, but an
		// interval that fires *during* teardown starts a transaction against a
		// pool that is closing, which surfaces as a connection error attributed
		// to a job rather than to the shutdown that caused it.
		onShutdown('jobs', stopJobRunner);
	}
};

/** The routes a staff session belongs to: the console, sign-in and the authorization server. */
function isStaffRoute(routeId: string | null): boolean {
	return routeId !== null && (routeId.startsWith('/(admin)/') || routeId.startsWith('/auth/'));
}

/**
 * A role's refusal of a console route (red-team F-03), decided here for every
 * method. A browser's page navigation is sent on to the console's refusal page
 * (`/(admin)/admin/refused`, which every role reaches) so the refusal renders
 * in the console's shell with its navigation and a way back; thrown here, it
 * could only be `src/error.html`, which knows neither the person nor the
 * console. A redirect rather than the refusal page served at this address:
 * rendered at another route than the browser's, the page would hydrate with a
 * breadcrumb and an active section that disagree with what the server drew.
 * Everything else, a form post and a page's data above all, is refused as
 * before, so no load or action of the refused route ever runs.
 */
function refuseRole(event: Parameters<Handle>[0]['event'], message: string): never {
	const method = event.request.method;
	if (
		(method === 'GET' || method === 'HEAD') &&
		!event.isDataRequest &&
		(event.request.headers.get('accept') ?? '').includes('text/html')
	) {
		// Which page was refused, from the matched route's id (the app's own
		// route table) up to its first parameter, never from the path as
		// written: the refusal page looks it up in `ADMIN_SECTIONS` and names
		// only a section it finds there, so nothing a link's author wrote is
		// echoed. Not looked up here: the section list carries the sidebar's
		// icon components, which the hook has no use for on any other request.
		const segments = (event.route.id ?? '').replace(/^\/\(admin\)\/admin\/?/, '').split('/');
		const firstParameter = segments.findIndex((segment) => segment.includes('['));
		const from = segments.slice(0, firstParameter === -1 ? undefined : firstParameter).join('/');
		redirect(
			303,
			`${localizePath('/admin/refused', event.locals.locale)}${from ? `?from=${from}` : ''}`
		);
	}
	error(403, { message, code: 'role' });
}

/** Whether a request names JSON among the media types it accepts, parameters aside. */
function acceptsJson(request: Request): boolean {
	return (request.headers.get('accept') ?? '')
		.split(',')
		.some((type) => type.split(';')[0]!.trim().toLowerCase() === 'application/json');
}

/** The gated subtree the requester cookie is scoped to. */
function isAccessRoute(routeId: string | null): boolean {
	return routeId === '/(portal)/access' || (routeId?.startsWith('/(portal)/access/') ?? false);
}

/**
 * Everything `handle` did before instrumentation, unchanged and at its original
 * indentation: the span belongs around this, not woven through it.
 */
async function handleRequest({ event, resolve }: Parameters<Handle>[0]): Promise<Response> {
	// The framework's cross-site form check, which vite.config.ts turns off so
	// that the token endpoint can be posted to from a terminal. First, ahead of
	// every return below and of any session or database work, so that no route
	// answers a forged form: the agent gate's 404 included, which would
	// otherwise tell a foreign page whether agents are on. Against
	// `event.url.origin`, the origin the framework compared with: adapter-node
	// builds the request URL from ORIGIN, or from the protocol and host headers
	// an operator named. Applied under `vite dev` too, where the framework's
	// was not: the dev server builds the URL from the Host a browser sent.
	if (
		isCrossSiteFormRequest({
			method: event.request.method,
			headers: event.request.headers,
			selfOrigin: event.url.origin,
			routeId: event.route.id
		})
	) {
		const message = `Cross-site ${event.request.method} form submissions are forbidden`;
		return acceptsJson(event.request)
			? Response.json({ message }, { status: 403 })
			: new Response(message, { status: 403 });
	}

	const { locales, defaultLocale } = getConfig();
	const route = classifyPath(event.url.pathname, COMPILED_LOCALES, locales);

	// A compiled-but-disabled locale is not a content path. Refusing it here
	// keeps `/en/avv` from degrading into a lookup for a document slugged "en"
	// the day an operator narrows LOCALES.
	// Answered here rather than thrown: an error thrown in `handle` goes out
	// without the directives added after `resolve` below, and a 404 with none
	// may be kept by a shared cache (RFC 9111 §4.2.2).
	if (route.kind === 'unknown-locale') {
		return staticErrorResponse(
			404,
			`Locale "${route.locale}" is not enabled on this deployment.`,
			event.isDataRequest || acceptsJson(event.request)
		);
	}

	// Agents, and SCIM, are off unless an operator turns them on (operations spec
	// §Identity and OAuth): then every path they use answers as if it did not
	// exist, before any session or database work, and a deployment that never
	// connects one carries none of the surface.
	// The console's Agents page, read by a signed-in person, is the one
	// exception: it is answered below, once the session is known, by the page's
	// own 404 in the console's shell rather than a bare English "Not found". By
	// the route the router matched, as the gate is; never a write, and never
	// anyone without a session.
	const agentsOff = agentRefused(route.path, event.route.id, getConfig());
	const consoleAgentsRead =
		event.route.id === '/(admin)/admin/agents' &&
		(event.request.method === 'GET' || event.request.method === 'HEAD');
	if (agentsOff && !consoleAgentsRead) return agentSurfaceNotFound();

	// Past the gate, so a deployment with agents off answers a preflight as it
	// answers everything else there; before any session work, which a
	// preflight carries nothing for. See `cors.ts` for why these routes only.
	const corsMethods = agentCorsMethods(event.route.id);
	if (corsMethods && event.request.method === 'OPTIONS') return agentPreflight(corsMethods);

	event.locals.pathLocale = route.kind === 'localized' ? route.locale : null;
	event.locals.locale =
		route.kind === 'localized'
			? route.locale
			: resolveLocale(
					{
						pathLocale: null,
						acceptLanguage: event.request.headers.get('accept-language') ?? undefined
					},
					locales,
					defaultLocale
				);

	event.locals.theme = parseTheme(event.cookies.get(THEME_COOKIE));

	event.locals.staff = null;
	const token = event.cookies.get(SESSION_COOKIE);

	if (token) {
		const session = await validateStaffSession(getDb(), token);
		const role = session?.user.role;

		if (session && isStaffRole(role)) {
			event.locals.staff = {
				id: session.user.id,
				email: session.user.email,
				name: session.user.name,
				role
			};
		} else if (isStaffRoute(event.route.id)) {
			// As with the requester cookie below, every attribute must match the
			// set or the deletion is rejected — see STAFF_COOKIE_OPTIONS. Only on
			// staff routes: a Set-Cookie on a cacheable portal page would be replayed
			// to every visitor (red-team F-11).
			event.cookies.delete(SESSION_COOKIE, STAFF_COOKIE_OPTIONS);
		}
	}

	if (agentsOff && !event.locals.staff) return agentSurfaceNotFound();

	// A form action and a `+server.ts` handler both run without the console
	// layout's load, so its redirect guards pages that are read and nothing that
	// is posted. Refused here, on the route the router matched rather than on the
	// path as written, which a percent-escape would slip past. Reads keep their
	// own answers: the layout's redirect for a page, a 403 for an export.
	if (
		!event.locals.staff &&
		event.route.id?.startsWith('/(admin)/') &&
		event.request.method !== 'GET' &&
		event.request.method !== 'HEAD'
	) {
		redirect(303, '/auth/sso/login');
	}

	// One anonymous form body must not hold the event loop (red-team F-26). Staff
	// uploads and the JSON API bound their bodies themselves; an anonymous
	// console post was redirected above, before its body is read.
	if (
		!event.locals.staff &&
		!event.route.id?.startsWith('/api/v2/') &&
		(await formBodyTooLarge(event.request))
	) {
		return new Response('Payload too large', {
			status: 413,
			headers: { 'cache-control': 'no-store' }
		});
	}

	// Page data is a read the layout does not guard either: `__data.json` runs
	// only the loads its `x-sveltekit-invalidated` mask names, so a mask that
	// skips the console layout skips its redirect and serves the page's own
	// load to anyone (red-team F-25). Answered here with the redirect the layout
	// would have sent, in the serialised form the client follows.
	if (!event.locals.staff && event.route.id?.startsWith('/(admin)/') && event.isDataRequest) {
		const returnTo = encodeURIComponent(event.url.pathname + event.url.search);
		return Response.json(
			{ type: 'redirect', location: `/auth/sso/login?returnTo=${returnTo}` },
			{ headers: { 'cache-control': 'no-store' } }
		);
	}

	// Default deny for a contributor: of the console, only the allow-listed
	// routes, for every method, so a page added later is refused to them until
	// someone decides otherwise. Keyed on the route the router matched, never on
	// the path as written: the router decodes a percent-escape before it
	// matches, so `/en/admin/%72equests` is the requests route all the same, as
	// `/%6Dcp` is the agent route (`agentRefused` in
	// `src/lib/server/http/agent-surface.ts`). `/admin` is where sign-in
	// returns, so a contributor is sent on from there rather than refused.
	if (event.locals.staff?.role === 'contributor' && event.route.id?.startsWith('/(admin)/')) {
		const method = event.request.method;
		if (event.route.id === '/(admin)/admin' && (method === 'GET' || method === 'HEAD')) {
			redirect(303, localizePath('/admin/library', event.locals.locale));
		}
		if (!contributorMayReach(event.route.id)) {
			refuseRole(event, 'This page is not open to contributors.');
		}
	}

	// The approver's boundary, by matched route for every method (red-team F-03).
	if (event.locals.staff?.role === 'approver' && !approverMayReach(event.route.id)) {
		refuseRole(event, 'This page is restricted to administrators.');
	}

	event.locals.requester = null;
	const requesterToken = event.cookies.get(REQUESTER_SESSION_COOKIE);

	if (requesterToken) {
		const session = await validateRequesterSession(getDb(), requesterToken);

		if (session) {
			event.locals.requester = {
				id: session.requester.id,
				email: session.requester.email,
				name: session.requester.name,
				company: session.requester.company
			};
		} else if (isAccessRoute(event.route.id)) {
			// Every attribute must match how it was set, or the delete silently
			// does nothing — see requesterCookieOptions. Only under `/access`: a
			// public page never sets a cookie.
			event.cookies.delete(REQUESTER_SESSION_COOKIE, requesterCookieOptions(event.locals.locale));
		}
	}

	// localeStorage.run MUST remain the outermost wrapper around resolve, or
	// server-rendered translations silently fall back to the base locale.
	return localeStorage.run({ locale: assertIsLocale(event.locals.locale) }, async () => {
		const response = await resolve(event, {
			transformPageChunk: ({ html }) =>
				html
					.replace('%lang%', event.locals.locale)
					// Admin responses only. A portal page is cacheable and sets no
					// cookie; HTML that varied by one would let a shared cache serve
					// one visitor's theme to another (spec §5.1).
					.replace(
						'%theme%',
						isAdminRoute(event.route.id) ? themeAttribute(event.locals.theme) : ''
					)
		});

		// Only the root layout's locale negotiation varies by Accept-Language, and
		// it answers with a redirect — so the header belongs on those responses
		// and on no others. Every content URL carries its locale in the path and
		// stays unconditionally cacheable.
		//
		// `unprefixed` alone was too wide a predicate, and had been since the API
		// shipped: it also covers `/sitemap.xml`, `/robots.txt`, `/branding.css`
		// and all of `/api`, none of which read the header — and a `Vary` on a
		// publicly cacheable document fragments a shared cache along a dimension
		// that cannot change the body. An `/auth` redirect still picks the header
		// up, which is inert: those are one-shot and uncacheable anyway.
		if (route.kind === 'unprefixed' && response.status >= 300 && response.status < 400) {
			response.headers.append('Vary', 'Accept-Language');
		}

		// The JSON API's own answers each say `no-store`; the ones the framework
		// writes for it do not: a method it has no handler for, a body over the
		// limit, a fault. By the matched route, as the agent gate is. The OpenAPI
		// document sets its own directive and keeps it. `/mcp` too (red-team F-24).
		if (
			(event.route.id?.startsWith('/api/v2/') || event.route.id === '/mcp') &&
			!response.headers.has('cache-control')
		) {
			response.headers.set('cache-control', 'no-store');
		}

		// Staff pages carry requester data, and a 200 with no directive may be
		// cached by heuristic (RFC 9111 §4.2.2; red-team F-12).
		if (isStaffRoute(event.route.id) && !response.headers.has('cache-control')) {
			response.headers.set('cache-control', 'private, no-store');
		}

		// On every answer of an agent route, the framework's own included, so a
		// browser client can read a 405 or a 413 as well as a route's answers.
		if (corsMethods) applyAgentCors(response.headers);

		// A rendered page (or its data) shown to a signed-in staff member carries
		// their address in the root layout's data, for the staff bar's way back
		// to the console. Off the staff routes such a page would otherwise go out
		// under the portal's shared-cache directive, and a shared cache would
		// hand one person's address to every visitor after them.
		const rendered =
			event.isDataRequest ||
			(response.headers.get('content-type')?.startsWith('text/html') ?? false);
		if (rendered && event.locals.staff && !isStaffRoute(event.route.id)) {
			response.headers.set('cache-control', 'private, no-store');
		}

		// An error page is never stored, whatever directive the page had set
		// before its load failed: SvelteKit applies a load's `setHeaders` to the
		// error response too, so a portal page that failed after setting its
		// shared-cache directive would serve the failure for that long.
		if (
			rendered &&
			response.status >= 400 &&
			!response.headers.get('cache-control')?.includes('no-store')
		) {
			response.headers.set('cache-control', 'no-store');
		}

		// Nor is any other 404, a file or an endpoint's included. Without a
		// directive a shared cache may keep one by heuristic (RFC 9111 §4.2.2),
		// so a section that answered 404 while empty could go on answering it
		// after its first item is published. A non-page response that sets its
		// own directive on a 404 keeps it; a rendered page's was replaced above.
		if (response.status === 404 && !response.headers.has('cache-control')) {
			response.headers.set('cache-control', 'no-store');
		}

		return response;
	});
}

/**
 * Opened at the very top of `handle`, ahead of locale classification and the
 * two session lookups. `event.route.id` and the method are both populated
 * before `handle` runs, so nothing is lost by starting here — and starting
 * later cost two things: `http.server.request.duration` is a semantic
 * convention name with a semantic convention meaning, and it under-reported by
 * a database round trip on every authenticated request; and the 404 for a
 * compiled-but-disabled locale was thrown before the span existed, so that
 * entire class of request was invisible in traces and metrics alike.
 *
 * The span wraps outside `localeStorage.run`, which stays the immediate wrapper
 * around `resolve` inside `handleRequest` — the rule CLAUDE.md states, and whose
 * breach shows up as SSR translations silently falling back to the base locale.
 */
/** What an agent path answers while its switch is off: as if it did not exist. */
function agentSurfaceNotFound(): Response {
	return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
}

export const handle: Handle = async (input) => {
	const routeId = input.event.route.id;
	const method = input.event.request.method;
	const started = performance.now();

	return withSpan(
		requestSpanName(method, routeId),
		{},
		async (span) => {
			// Called on every exit path, a throw included, so no failure between
			// here and `resolve` can drop a request out of both signals at once.
			const record = (status: number) => {
				const attributes = requestAttributes({ method, routeId, status });

				// One set of values, put on the span and handed to the histogram, so
				// the two cannot drift — including the unmatched-route omission.
				span.setAttributes(attributes);
				recordRequestDuration(attributes, (performance.now() - started) / 1000);
			};

			try {
				const response = await handleRequest(input);
				record(response.status);
				return response;
			} catch (cause) {
				// A SvelteKit `error()` carries the status the response will have;
				// anything else SvelteKit renders as a 500, so that is the honest
				// fallback. Approximate rather than observed — the response is built
				// above us — but an approximate status beats the invisibility this
				// replaces, where a throw produced no span attributes and no data
				// point at all.
				// A thrown `redirect()` (an anonymous console post, a contributor
				// sent on to the library) is an answer with its own status too, and
				// was counted as a 500 before.
				record(isHttpError(cause) || isRedirect(cause) ? cause.status : 500);
				throw cause;
			}
		},
		// SERVER rather than the SDK's default INTERNAL — see `withSpan`'s `kind`
		// parameter for why the kind is as permanent as the span name.
		SpanKind.SERVER
	);
};

/**
 * An unanticipated error is logged by name, code and, for a failed query, its statement with
 * placeholders, never by its message: drizzle's and Postgres' messages quote the values sent.
 */
function unknownFault(caught: unknown): { name: string; code?: string; query?: string } {
	if (!(caught instanceof Error)) return { name: typeof caught };
	const code = errorCode(caught) ?? errorCode(caught.cause);
	if (caught instanceof DrizzleQueryError)
		return { name: 'DrizzleQueryError', code, query: caught.query };
	return { name: caught.name, code };
}

function errorCode(value: unknown): string | undefined {
	const code = (value as { code?: unknown } | null | undefined)?.code;
	return typeof code === 'string' ? code : undefined;
}

/**
 * Deliberately does not log `error.cause`. `openid-client` attaches the
 * callback request — including the authorization code, and on some flows the
 * client secret — as the cause of its errors, and SvelteKit's default handler
 * `console.error`s the whole chain, writing credentials into the operator's
 * logs. Route, a correlation id and what `unknownFault` keeps are enough to
 * investigate.
 */
export const handleError: HandleServerError = ({ kind, error: caught, event }) => {
	// `error(...)` calls arrive here too. Those are answers the app chose, not
	// faults: a returned body would replace the one the call site
	// wrote (`code: 'search-throttled'` included), and logging them would fill
	// the error log with every throttled search.
	if (kind === 'app') return;

	// The identifier in the log line is the identifier in the trace backend
	// when tracing is on; a uuid remains the fallback when it is not, so the
	// line is never without one.
	const id = activeTraceId() ?? crypto.randomUUID();
	const status = kind === 'unknown' ? 500 : caught.status;
	// A 4xx the framework raised — an unmatched path, above all — is the
	// visitor's mistake, not the server's. Browsers ask for /favicon.ico and
	// /apple-touch-icon.png on their own, and scanners probe at will, so logged
	// as errors these buried the faults the error log is for. Still logged, at
	// `info`, because an unmatched path is what a probe looks like.
	const fault = status >= 500;

	(fault ? console.error : console.log)(
		JSON.stringify({
			level: fault ? 'error' : 'info',
			id,
			status,
			method: event.request.method,
			route: event.route.id,
			// A framework error's message is only the status text, and `route` is
			// null for an unmatched path, so without this a 404 names no request.
			path: event.url.pathname,
			...(kind !== 'unknown' ? { message: caught.message } : unknownFault(caught))
		})
	);

	// Only the id: the status and the visitor-safe message ('Internal Error'
	// for an unknown error) are inherited, so nothing from `caught` leaks.
	return { id };
};
