import { z } from 'zod';

/*
 * The SCIM 2.0 wire format (RFC 7643, RFC 7644), for the one resource this
 * application serves: `User`, reduced to the four attributes it keeps.
 *
 * Deliberately lenient on input. IdP SCIM clients differ in what they send —
 * Entra ID sends PATCH values as the strings "True" and "False", omits `path`
 * on some operations, and sends `emails`, `name` and enterprise-extension
 * attributes nobody here stores — and a client that receives a 400 for an
 * attribute it was configured to map stops provisioning altogether. So an
 * attribute this application does not keep is accepted and ignored, and only
 * a value it does keep, in a shape it cannot read, is refused.
 */

export const SCIM_CONTENT_TYPE = 'application/scim+json';
export const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

/** The page size ceiling, and the default when a client names none. */
export const MAX_PAGE_SIZE = 100;

const MAX_START_INDEX = 2 ** 31;

/** RFC 7644 §3.12's error, with its `scimType` where the RFC defines one. */
export class ScimError extends Error {
	constructor(
		readonly status: number,
		readonly scimType: string | undefined,
		detail: string
	) {
		super(detail);
	}
}

/**
 * `no-store` as on every `/api/v1` response (inbound API spec §2): a SCIM
 * resource names a staff member, and the `/api` subtree is otherwise
 * cacheable.
 */
export function scimResponse(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	return new Response(body === null ? null : JSON.stringify(body), {
		status,
		headers: { 'content-type': SCIM_CONTENT_TYPE, 'cache-control': 'no-store', ...headers }
	});
}

export function scimErrorResponse(error: ScimError): Response {
	return scimResponse(
		{
			schemas: [ERROR_SCHEMA],
			status: String(error.status),
			...(error.scimType === undefined ? {} : { scimType: error.scimType }),
			detail: error.message
		},
		error.status
	);
}

/** What this application keeps of a SCIM `User`. */
export interface UserFields {
	userName: string;
	externalId: string | null;
	displayName: string | null;
	active: boolean;
}

/** Entra ID sends "True"/"False" in PATCH values; everyone else sends booleans. */
function readBoolean(value: unknown): boolean {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'string' && /^(true|false)$/i.test(value)) {
		return value.toLowerCase() === 'true';
	}
	throw new ScimError(400, 'invalidValue', 'active must be a boolean');
}

// 256 bounds what a client can write into a column read on every login; a
// sign-in name or a directory id is far shorter.
const userName = z.string().trim().min(1).max(256);
const optionalText = z.string().trim().max(256).nullish();

const userBody = z.object({
	userName,
	externalId: optionalText,
	displayName: optionalText,
	active: z.unknown().optional()
});

/** A POST or PUT body. `active` defaults to true, as RFC 7643 §4.1.1 leaves it. */
export function parseUserBody(body: unknown): UserFields {
	const parsed = userBody.safeParse(body);
	if (!parsed.success) {
		// Named after the attribute that failed: an operator reading the IdP's
		// provisioning log otherwise chases a userName that was there all along.
		const attribute = parsed.error.issues[0]?.path[0];
		throw new ScimError(
			400,
			'invalidValue',
			typeof attribute === 'string' && attribute !== 'userName'
				? `${attribute} must be a string of at most 256 characters`
				: 'userName is required'
		);
	}

	return {
		userName: parsed.data.userName,
		externalId: parsed.data.externalId || null,
		displayName: parsed.data.displayName || null,
		active: parsed.data.active === undefined ? true : readBoolean(parsed.data.active)
	};
}

type Kept = keyof UserFields;

/**
 * The attribute a PATCH path names, if it is one this application keeps. A
 * path may carry the core schema's URN as a prefix (RFC 7644 §3.10).
 */
function keptAttribute(path: string): Kept | null {
	const bare = path.startsWith(`${USER_SCHEMA}:`) ? path.slice(USER_SCHEMA.length + 1) : path;

	switch (bare.toLowerCase()) {
		case 'username':
			return 'userName';
		case 'externalid':
			return 'externalId';
		case 'displayname':
			return 'displayName';
		case 'active':
			return 'active';
		default:
			return null;
	}
}

function assign(fields: UserFields, attribute: Kept, value: unknown): void {
	switch (attribute) {
		case 'active':
			fields.active = readBoolean(value);
			return;
		case 'userName': {
			const parsed = userName.safeParse(value);
			if (!parsed.success) throw new ScimError(400, 'invalidValue', 'userName must be a string');
			fields.userName = parsed.data;
			return;
		}
		default: {
			const parsed = optionalText.safeParse(value);
			if (!parsed.success)
				throw new ScimError(400, 'invalidValue', `${attribute} must be a string`);
			fields[attribute] = parsed.data || null;
		}
	}
}

const patchBody = z.object({
	Operations: z
		.array(
			z.object({
				op: z.string(),
				path: z.string().optional(),
				value: z.unknown().optional()
			})
		)
		.min(1)
});

/** RFC 7644 §3.5.2, over the attributes this application keeps. */
export function applyPatch(current: UserFields, body: unknown): UserFields {
	const parsed = patchBody.safeParse(body);
	if (!parsed.success) throw new ScimError(400, 'invalidSyntax', 'Operations is required');

	const next = { ...current };

	for (const operation of parsed.data.Operations) {
		const op = operation.op.toLowerCase();

		if (op === 'remove') {
			const attribute = operation.path === undefined ? null : keptAttribute(operation.path);
			if (attribute === 'userName' || attribute === 'active') {
				throw new ScimError(400, 'mutability', `${attribute} cannot be removed`);
			}
			if (attribute !== null) next[attribute] = null;
			continue;
		}

		if (op !== 'add' && op !== 'replace') {
			throw new ScimError(400, 'invalidSyntax', `unsupported op: ${operation.op}`);
		}

		if (operation.path !== undefined) {
			const attribute = keptAttribute(operation.path);
			if (attribute !== null) assign(next, attribute, operation.value);
			continue;
		}

		// No path: the value is an object of attributes (RFC 7644 §3.5.2.1).
		if (typeof operation.value !== 'object' || operation.value === null) {
			throw new ScimError(400, 'invalidValue', 'an operation without a path needs an object');
		}
		for (const [path, value] of Object.entries(operation.value)) {
			const attribute = keptAttribute(path);
			if (attribute !== null) assign(next, attribute, value);
		}
	}

	return next;
}

export interface UserFilter {
	attribute: 'userName' | 'externalId';
	value: string;
}

const FILTER = /^\s*(userName|externalId)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

/**
 * The one filter shape IdP clients send before creating a user — `userName eq
 * "…"`, or `externalId eq "…"` — and nothing else. A general filter grammar
 * would be a large parser for no client that needs it.
 */
export function parseFilter(filter: string | null): UserFilter | null {
	if (filter === null || filter.trim() === '') return null;

	const match = FILTER.exec(filter);
	if (!match) throw new ScimError(400, 'invalidFilter', 'only userName eq and externalId eq');

	return {
		attribute: match[1]!.toLowerCase() === 'username' ? 'userName' : 'externalId',
		value: match[2]!.replace(/\\(.)/g, '$1')
	};
}

/** RFC 7644 §3.4.2.4: 1-based, and a count past the ceiling is clamped, not refused. */
export function parsePaging(params: URLSearchParams): { startIndex: number; count: number } {
	const startIndex = Number.parseInt(params.get('startIndex') ?? '1', 10);
	const count = Number.parseInt(params.get('count') ?? String(MAX_PAGE_SIZE), 10);

	// Capped because it becomes an OFFSET: past Postgres's bigint range the query
	// fails and the client gets a 500 for what is only a page beyond the end.
	return {
		startIndex:
			Number.isFinite(startIndex) && startIndex >= 1 ? Math.min(startIndex, MAX_START_INDEX) : 1,
		count: Number.isFinite(count) ? Math.min(Math.max(count, 0), MAX_PAGE_SIZE) : MAX_PAGE_SIZE
	};
}
