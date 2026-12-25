import { error, isHttpError, isRedirect, redirect, type RequestEvent } from '@sveltejs/kit';
import type { Handle, HandleServerError, ServerInit } from '@sveltejs/kit/hooks';
import type { RouteId } from '$app/types';
import { AsyncLocalStorage } from 'node:async_hooks';
import { SpanKind } from '@opentelemetry/api';
import { sql } from 'drizzle-orm';

import {
	SESSION_COOKIE,
	STAFF_COOKIE_OPTIONS,
	validateStaffSession
} from '#lib/server/auth/session.ts';
import { CONSOLE_ENDPOINTS, isConsoleRoute, roleReaches } from '#lib/server/auth/console-routes.ts';
import { isStaffRole } from '#lib/server/auth/roles.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { closeDb, getDb } from '#lib/server/db/instance.ts';
import { unknownFault } from '#lib/server/fault.ts';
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
import {
	classifyPath,
	localizeAnyPath,
	localizePath,
	resolveLocale,
	type LocaleRoute
} from '#lib/i18n/locale.ts';
import { assertIsLocale, overwriteServerAsyncLocalStorage } from '#lib/paraglide/runtime.js';
import type { RoutePrefix } from '#lib/route-prefix.ts';
import { isAdminRoute, parseTheme, THEME_COOKIE, themeAttribute } from '#lib/theme.ts';
import {
	activeTraceId,
	recordRequestDuration,
	requestAttributes,
	requestSpanName,
	withSpan
} from '#lib/server/telemetry/index.ts';

type Locale = ReturnType<typeof assertIsLocale>;

// Not `paraglideMiddleware`, which applies its own URL-strategy redirects.
const localeStorage = new AsyncLocalStorage<{ locale?: Locale }>();
overwriteServerAsyncLocalStorage(localeStorage);

export const init: ServerInit = async () => {
	try {
		getConfig();
	} catch (cause) {
		console.error(cause instanceof Error ? cause.message : cause);
		process.exit(1);
	}

	onShutdown('database', closeDb);

	// First of the network checks: a container's network can come up after the process does.
	try {
		await waitForDatabase(() => getDb().execute(sql`select 1`));
	} catch (cause) {
		console.error(cause instanceof Error ? cause.message : cause);
		process.exit(1);
	}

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

	const { startTelemetry, shutdownTelemetry } = await import('#lib/server/telemetry/provider.ts');
	await startTelemetry(getConfig().telemetry);

	onShutdown('telemetry', shutdownTelemetry);

	// Drizzle's migrator takes no lock, so operators with several replicas set RUN_MIGRATIONS=false.
	if (getConfig().runMigrations) {
		const { migrate } = await import('drizzle-orm/postgres-js/migrator');
		await withSpan('database migrate', {}, () =>
			migrate(getDb(), { migrationsFolder: './drizzle' })
		);

		// Not an exit: the portal does not depend on this. Without migrations the table may not exist.
		const { ActivityIdsUnfit, activityIdsFit } = await import('#lib/server/audit/stream.ts');
		if (!(await activityIdsFit(getDb()))) {
			console.error(
				JSON.stringify({
					level: 'error',
					scope: 'activity',
					message: new ActivityIdsUnfit().message
				})
			);
		}
	}

	// Imported dynamically so `pnpm build` needs neither config nor a database.
	if (getConfig().runJobs) {
		const { shutdownJobRunner, startJobRunner } = await import('#lib/server/jobs/index.ts');
		startJobRunner();
		onShutdown('jobs', shutdownJobRunner);
	}
};

function isStaffRoute(routeId: RouteId | null): boolean {
	return (
		routeId !== null &&
		(routeId.startsWith('/(admin)/' satisfies RoutePrefix) ||
			routeId.startsWith('/auth/' satisfies RoutePrefix))
	);
}

function signInPath({ url, locals }: RequestEvent): string {
	// Sign-in returns only to a path with a locale.
	const path =
		locals.pathLocale === null ? localizeAnyPath(url.pathname, locals.locale) : url.pathname;
	return `/auth/sso/login?returnTo=${encodeURIComponent(path + url.search)}`;
}

/** Redirects a page: an error thrown in `handle` renders only the bare `src/error.html`. */
function refuseRole(event: RequestEvent, message: string): never {
	if (
		isRead(event.request) &&
		!event.isDataRequest &&
		(event.request.headers.get('accept') ?? '').includes('text/html')
	) {
		// The matched route's id: the path as written would echo text a link's author chose.
		const from = (event.route.id ?? '')
			.replace(/^\/\(admin\)\/admin\/?/, '')
			.split('/')
			.filter((segment) => !segment.includes('['))
			.join('/');
		redirect(
			303,
			`${localizePath('/admin/refused', event.locals.locale)}${from ? `?from=${from}` : ''}`
		);
	}
	error(403, { message, code: 'role' });
}

function acceptsJson(request: Request): boolean {
	return (request.headers.get('accept') ?? '')
		.split(',')
		.some((type) => type.split(';')[0]!.trim().toLowerCase() === 'application/json');
}

function isAccessRoute(routeId: RouteId | null): boolean {
	return (
		routeId === '/(portal)/access' ||
		(routeId?.startsWith('/(portal)/access/' satisfies RoutePrefix) ?? false)
	);
}

type Answer = Response | undefined;

function refuseForgedForm({ request, url, route }: RequestEvent): Answer {
	// Replaces the framework's check, off in vite.config.ts.
	const forged = isCrossSiteFormRequest({
		method: request.method,
		headers: request.headers,
		selfOrigin: url.origin,
		routeId: route.id
	});
	if (!forged) return;
	const message = `Cross-site ${request.method} form submissions are forbidden`;
	return acceptsJson(request)
		? Response.json({ message }, { status: 403 })
		: new Response(message, { status: 403 });
}

/** Otherwise `/en/avv` would become a lookup for a document slugged "en". */
function refuseUnknownLocale(event: RequestEvent, path: LocaleRoute): Answer {
	if (path.kind !== 'unknown-locale') return;
	return staticErrorResponse(
		404,
		`Locale "${path.locale}" is not enabled on this deployment.`,
		event.isDataRequest || acceptsJson(event.request)
	);
}

function refuseAgentPaths(event: RequestEvent, path: LocaleRoute): Answer {
	// Left to `refuseAgentsPage`, which needs the staff session.
	const readsAgentsPage = event.route.id === '/(admin)/admin/agents' && isRead(event.request);
	if (!readsAgentsPage && agentPathOff(event, path)) return agentSurfaceNotFound();
}

function answerPreflight({ request, route }: RequestEvent): Answer {
	const methods = agentCorsMethods(route.id);
	if (methods && request.method === 'OPTIONS') return agentPreflight(methods);
}

function setLocaleAndTheme(
	{ locals, request, route, cookies }: RequestEvent,
	path: LocaleRoute
): undefined {
	const { locales, defaultLocale } = getConfig();
	locals.pathLocale = path.kind === 'localized' ? path.locale : null;
	locals.locale =
		path.kind === 'localized'
			? path.locale
			: resolveLocale(
					{
						pathLocale: null,
						// Cached for everyone and never redirected, so its language cannot follow the header.
						acceptLanguage:
							route.id === '/llms.txt'
								? undefined
								: (request.headers.get('accept-language') ?? undefined)
					},
					locales,
					defaultLocale
				);
	locals.theme = parseTheme(cookies.get(THEME_COOKIE));
}

async function readStaffSession({ locals, cookies, route }: RequestEvent): Promise<undefined> {
	locals.staff = null;
	const token = cookies.get(SESSION_COOKIE);
	if (!token) return;

	const session = await validateStaffSession(getDb(), token);
	const role = session?.user.role;
	if (session && isStaffRole(role)) {
		const { id, email, name } = session.user;
		locals.staff = { id, email, name, role };
	} else if (isStaffRoute(route.id)) {
		// Only on staff routes: a Set-Cookie on a cacheable portal page would be replayed to every
		// visitor.
		cookies.delete(SESSION_COOKIE, STAFF_COOKIE_OPTIONS);
	}
}

/** A signed-in person gets the page's own 404 instead. */
function refuseAgentsPage(event: RequestEvent, path: LocaleRoute): Answer {
	if (!event.locals.staff && agentPathOff(event, path)) return agentSurfaceNotFound();
}

/** Form actions and `+server.ts` run without the layout's load. */
function redirectConsoleWrite({ locals, request, route }: RequestEvent): undefined {
	if (!locals.staff && consoleRouteOf(route.id) && !isRead(request)) {
		redirect(303, '/auth/sso/login');
	}
}

/** One anonymous form body must not hold the event loop. */
async function refuseLargeForm({ locals, request, route }: RequestEvent): Promise<Answer> {
	if (locals.staff || route.id?.startsWith('/api/v2/' satisfies RoutePrefix)) return;
	if (!(await formBodyTooLarge(request))) return;
	return new Response('Payload too large', {
		status: 413,
		headers: { 'cache-control': 'no-store' }
	});
}

function guardConsole(event: RequestEvent): Answer {
	const consoleRoute = consoleRouteOf(event.route.id);
	if (!consoleRoute) return;
	const { staff, locale } = event.locals;

	// `__data.json` runs only the loads its mask names, so a request could skip the layout and its
	// redirect.
	if (!staff && event.isDataRequest) {
		return Response.json(
			{ type: 'redirect', location: signInPath(event) },
			{ headers: { 'cache-control': 'no-store' } }
		);
	}

	const asJson = event.isDataRequest || acceptsJson(event.request);
	if (!isConsoleRoute(consoleRoute)) {
		console.error(
			JSON.stringify({
				level: 'error',
				scope: 'console',
				route: consoleRoute,
				message: 'refused: this route has no entry in CONSOLE_ROUTES'
			})
		);
		return staticErrorResponse(403, 'This address is not open to any role.', asJson);
	}

	if (!staff) {
		// Returning from sign-in to an endpoint would start a download nobody asked for.
		if (CONSOLE_ENDPOINTS.has(consoleRoute)) {
			return staticErrorResponse(403, 'Sign in to the console to open this address.', asJson);
		}
		redirect(303, signInPath(event));
	}

	if (staff.role === 'contributor' && consoleRoute === '/(admin)/admin' && isRead(event.request)) {
		redirect(303, localizePath('/admin/library', locale));
	}
	if (!roleReaches(staff.role, consoleRoute)) {
		refuseRole(event, 'Your role does not include this page.');
	}
}

async function readRequesterSession({ locals, cookies, route }: RequestEvent): Promise<undefined> {
	locals.requester = null;
	const token = cookies.get(REQUESTER_SESSION_COOKIE);
	if (!token) return;

	const session = await validateRequesterSession(getDb(), token);
	if (session) {
		const { id, email, name, company } = session.requester;
		locals.requester = { id, email, name, company };
	} else if (isAccessRoute(route.id)) {
		cookies.delete(REQUESTER_SESSION_COOKIE, requesterCookieOptions(locals.locale));
	}
}

/** Run in this order before the route. The first that answers ends the request. */
const STEPS = [
	refuseForgedForm,
	refuseUnknownLocale,
	refuseAgentPaths,
	answerPreflight,
	setLocaleAndTheme,
	readStaffSession,
	refuseAgentsPage,
	redirectConsoleWrite,
	refuseLargeForm,
	guardConsole,
	readRequesterSession
];

async function handleRequest({ event, resolve }: Parameters<Handle>[0]): Promise<Response> {
	const path = classifyPath(event.url.pathname, COMPILED_LOCALES, getConfig().locales);
	for (const step of STEPS) {
		const answer = await step(event, path);
		if (answer) return answer;
	}

	// Must stay outermost around resolve, or SSR translations silently fall back to the base locale.
	return localeStorage.run({ locale: assertIsLocale(event.locals.locale) }, async () => {
		const response = await resolve(event, {
			transformPageChunk: ({ html }) =>
				html
					.replace('%lang%', event.locals.locale)
					// Admin only: a shared cache could serve one visitor's themed page to another.
					.replace(
						'%theme%',
						isAdminRoute(event.route.id) ? themeAttribute(event.locals.theme) : ''
					)
		});
		setAnswerHeaders(event, path, response);
		return response;
	});
}

function setAnswerHeaders(event: RequestEvent, path: LocaleRoute, response: Response): void {
	// Only the locale redirect reads the header; on a cacheable page it would fragment shared
	// caches.
	if (path.kind === 'unprefixed' && response.status >= 300 && response.status < 400) {
		response.headers.append('Vary', 'Accept-Language');
	}

	// For answers the framework writes itself: a 405, a body over the limit, a fault.
	if (
		(event.route.id?.startsWith('/api/v2/' satisfies RoutePrefix) || event.route.id === '/mcp') &&
		!response.headers.has('cache-control')
	) {
		response.headers.set('cache-control', 'no-store');
	}

	// A 200 with no directive may be cached by heuristic (RFC 9111 §4.2.2).
	if (isStaffRoute(event.route.id) && !response.headers.has('cache-control')) {
		response.headers.set('cache-control', 'private, no-store');
	}

	if (agentCorsMethods(event.route.id)) applyAgentCors(response.headers);

	// The page carries the signed-in person's address, so no shared cache may keep it.
	const rendered =
		event.isDataRequest || (response.headers.get('content-type')?.startsWith('text/html') ?? false);
	if (rendered && event.locals.staff && !isStaffRoute(event.route.id)) {
		response.headers.set('cache-control', 'private, no-store');
	}

	// SvelteKit applies a load's `setHeaders`, a shared-cache directive included, to the error too.
	if (
		rendered &&
		response.status >= 400 &&
		!response.headers.get('cache-control')?.includes('no-store')
	) {
		response.headers.set('cache-control', 'no-store');
	}

	// Without a directive a shared cache may keep a 404 by heuristic (RFC 9111 §4.2.2).
	if (response.status === 404 && !response.headers.has('cache-control')) {
		response.headers.set('cache-control', 'no-store');
	}
}

const isRead = ({ method }: Request) => method === 'GET' || method === 'HEAD';

/** By route: the router decodes `/en/admin/%72equests` before it matches. */
function consoleRouteOf(routeId: RouteId | null) {
	return routeId?.startsWith('/(admin)/' satisfies RoutePrefix) ? routeId : null;
}

const agentPathOff = (event: RequestEvent, path: LocaleRoute) =>
	path.kind !== 'unknown-locale' && agentRefused(path.path, event.route.id, getConfig());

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
			const record = (status: number) => {
				const attributes = requestAttributes({ method, routeId, status });

				span.setAttributes(attributes);
				recordRequestDuration(attributes, (performance.now() - started) / 1000);
			};

			try {
				const response = await handleRequest(input);
				record(response.status);
				return response;
			} catch (cause) {
				record(isHttpError(cause) || isRedirect(cause) ? cause.status : 500);
				throw cause;
			}
		},
		SpanKind.SERVER
	);
};

// `openid-client` attaches the callback request, authorization code included, to `error.cause`.
export const handleError: HandleServerError = ({ kind, error: caught, event }) => {
	// `error(...)` calls arrive here too, and a body returned here would replace theirs.
	if (kind === 'app') return;

	const id = activeTraceId() ?? crypto.randomUUID();
	const status = kind === 'unknown' ? 500 : caught.status;
	// Logged as errors, probes and favicon requests would bury real faults.
	const fault = status >= 500;

	(fault ? console.error : console.log)(
		JSON.stringify({
			level: fault ? 'error' : 'info',
			id,
			status,
			method: event.request.method,
			route: event.route.id,
			// `route` is null for an unmatched path.
			path: event.url.pathname,
			...(kind !== 'unknown' ? { message: caught.message } : unknownFault(caught))
		})
	);

	return { id };
};
