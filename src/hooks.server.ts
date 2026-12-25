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
import { CONSOLE_ENDPOINTS, CONSOLE_ROUTES, roleReaches } from '#lib/server/auth/console-routes.ts';
import { isStaffRole } from '#lib/server/auth/roles.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { closeDb, getDb } from '#lib/server/db/instance.ts';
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

	const { startTelemetry, shutdownTelemetry } = await import('#lib/server/telemetry/index.ts');
	await startTelemetry(getConfig().telemetry);

	onShutdown('telemetry', shutdownTelemetry);

	// Drizzle's migrator takes no lock, so operators with several replicas set RUN_MIGRATIONS=false.
	if (getConfig().runMigrations) {
		const { migrate } = await import('drizzle-orm/postgres-js/migrator');
		await withSpan('database migrate', {}, () =>
			migrate(getDb(), { migrationsFolder: './drizzle' })
		);

		// Not an exit: only the activity feed depends on this. Without migrations the table may not
		// exist.
		const { activityIdsFit } = await import('#lib/server/rest/activity.ts');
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

	// Imported dynamically so `pnpm build` needs neither config nor a database.
	if (getConfig().runJobs) {
		const { shutdownJobRunner, startJobRunner } = await import('#lib/server/jobs/index.ts');
		startJobRunner();
		onShutdown('jobs', shutdownJobRunner);
	}
};

function isStaffRoute(routeId: string | null): boolean {
	return routeId !== null && (routeId.startsWith('/(admin)/') || routeId.startsWith('/auth/'));
}

function signInPath({ url, locals }: Parameters<Handle>[0]['event']): string {
	// Sign-in returns only to a path with a locale.
	const path =
		locals.pathLocale === null ? localizePath(url.pathname, locals.locale) : url.pathname;
	return `/auth/sso/login?returnTo=${encodeURIComponent(path + url.search)}`;
}

/** Redirects a page: an error thrown in `handle` renders only the bare `src/error.html`. */
function refuseRole(event: Parameters<Handle>[0]['event'], message: string): never {
	const method = event.request.method;
	if (
		(method === 'GET' || method === 'HEAD') &&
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

function isAccessRoute(routeId: string | null): boolean {
	return routeId === '/(portal)/access' || (routeId?.startsWith('/(portal)/access/') ?? false);
}

async function handleRequest({ event, resolve }: Parameters<Handle>[0]): Promise<Response> {
	// Replaces the framework's check, off in vite.config.ts. First, so no route answers a forged
	// form.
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

	// Otherwise `/en/avv` would become a lookup for a document slugged "en". Returned, not thrown: a
	// thrown error skips the `no-store` set after `resolve` below.
	if (route.kind === 'unknown-locale') {
		return staticErrorResponse(
			404,
			`Locale "${route.locale}" is not enabled on this deployment.`,
			event.isDataRequest || acceptsJson(event.request)
		);
	}

	// A signed-in person's read of the Agents page gets the page's own 404 instead.
	const agentsOff = agentRefused(route.path, event.route.id, getConfig());
	const consoleAgentsRead =
		event.route.id === '/(admin)/admin/agents' &&
		(event.request.method === 'GET' || event.request.method === 'HEAD');
	if (agentsOff && !consoleAgentsRead) return agentSurfaceNotFound();

	const corsMethods = agentCorsMethods(event.route.id);
	if (corsMethods && event.request.method === 'OPTIONS') return agentPreflight(corsMethods);

	event.locals.pathLocale = route.kind === 'localized' ? route.locale : null;
	event.locals.locale =
		route.kind === 'localized'
			? route.locale
			: resolveLocale(
					{
						pathLocale: null,
						// Cached for everyone and never redirected, so its language cannot follow the header.
						acceptLanguage:
							event.route.id === '/llms.txt'
								? undefined
								: (event.request.headers.get('accept-language') ?? undefined)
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
			// Only on staff routes: a Set-Cookie on a cacheable portal page would be replayed to every
			// visitor.
			event.cookies.delete(SESSION_COOKIE, STAFF_COOKIE_OPTIONS);
		}
	}

	if (agentsOff && !event.locals.staff) return agentSurfaceNotFound();

	// Form actions and `+server.ts` run without the layout's load. By route, as an escaped path slips
	// past.
	if (
		!event.locals.staff &&
		event.route.id?.startsWith('/(admin)/') &&
		event.request.method !== 'GET' &&
		event.request.method !== 'HEAD'
	) {
		redirect(303, '/auth/sso/login');
	}

	// One anonymous form body must not hold the event loop.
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

	// By route: the router decodes `/en/admin/%72equests` before it matches.
	const consoleRoute = event.route.id?.startsWith('/(admin)/') ? event.route.id : null;

	// `__data.json` runs only the loads its mask names, so a request could skip the layout and its
	// redirect.
	if (!event.locals.staff && consoleRoute && event.isDataRequest) {
		return Response.json(
			{ type: 'redirect', location: signInPath(event) },
			{ headers: { 'cache-control': 'no-store' } }
		);
	}

	if (consoleRoute) {
		const asJson = event.isDataRequest || acceptsJson(event.request);
		if (!Object.hasOwn(CONSOLE_ROUTES, consoleRoute)) {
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

		const { staff } = event.locals;
		if (!staff) {
			// Returning from sign-in to an endpoint would start a download nobody asked for.
			if (CONSOLE_ENDPOINTS.has(consoleRoute)) {
				return staticErrorResponse(403, 'Sign in to the console to open this address.', asJson);
			}
			redirect(303, signInPath(event));
		}

		const method = event.request.method;
		if (
			staff.role === 'contributor' &&
			consoleRoute === '/(admin)/admin' &&
			(method === 'GET' || method === 'HEAD')
		) {
			redirect(303, localizePath('/admin/library', event.locals.locale));
		}
		if (!roleReaches(staff.role, consoleRoute)) {
			refuseRole(event, 'Your role does not include this page.');
		}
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
			event.cookies.delete(REQUESTER_SESSION_COOKIE, requesterCookieOptions(event.locals.locale));
		}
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

		// Only the locale redirect reads the header; on a cacheable page it would fragment shared
		// caches.
		if (route.kind === 'unprefixed' && response.status >= 300 && response.status < 400) {
			response.headers.append('Vary', 'Accept-Language');
		}

		// For answers the framework writes itself: a 405, a body over the limit, a fault.
		if (
			(event.route.id?.startsWith('/api/v2/') || event.route.id === '/mcp') &&
			!response.headers.has('cache-control')
		) {
			response.headers.set('cache-control', 'no-store');
		}

		// A 200 with no directive may be cached by heuristic (RFC 9111 §4.2.2).
		if (isStaffRoute(event.route.id) && !response.headers.has('cache-control')) {
			response.headers.set('cache-control', 'private, no-store');
		}

		if (corsMethods) applyAgentCors(response.headers);

		// The page carries the signed-in person's address, so no shared cache may keep it.
		const rendered =
			event.isDataRequest ||
			(response.headers.get('content-type')?.startsWith('text/html') ?? false);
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

		return response;
	});
}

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

/** Never logs the message: drizzle's and Postgres' messages quote the values sent. */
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
