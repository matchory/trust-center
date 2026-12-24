import { z } from 'zod';

// Attributes not kept are ignored: an IdP client that gets a 400 for one stops provisioning
// altogether.

export const SCIM_CONTENT_TYPE = 'application/scim+json';
export const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

export const MAX_PAGE_SIZE = 100;

const MAX_START_INDEX = 2 ** 31;

export class ScimError extends Error {
	constructor(
		readonly status: number,
		readonly scimType: string | undefined,
		detail: string
	) {
		super(detail);
	}
}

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

const userName = z.string().trim().min(1).max(256);
const optionalText = z.string().trim().max(256).nullish();

const userBody = z.object({
	userName,
	externalId: optionalText,
	displayName: optionalText,
	active: z.unknown().optional()
});

export function parseUserBody(body: unknown): UserFields {
	const parsed = userBody.safeParse(body);
	if (!parsed.success) {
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

/** A path may carry the core schema's URN as a prefix (RFC 7644 §3.10). */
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

export interface GroupFields {
	displayName: string;
	externalId: string | null;
	members: ReadonlySet<string>;
}

const memberList = z.array(z.object({ value: z.uuid().toLowerCase() }));

const groupBody = z.object({
	displayName: userName,
	externalId: optionalText,
	members: memberList.nullish()
});

function readMembers(value: unknown): string[] {
	const parsed = memberList.safeParse(Array.isArray(value) ? value : [value]);
	if (!parsed.success) {
		throw new ScimError(400, 'invalidValue', 'members must be a list of { value: <user id> }');
	}
	return parsed.data.map((member) => member.value);
}

/** `members` is null where the body names none: read as an empty group, it would end access. */
export function parseGroupBody(
	body: unknown
): Omit<GroupFields, 'members'> & { members: ReadonlySet<string> | null } {
	const parsed = groupBody.safeParse(body);
	if (!parsed.success) {
		const attribute = String(parsed.error.issues[0]?.path[0] ?? 'displayName');
		throw new ScimError(400, 'invalidValue', `${attribute} is missing or not valid`);
	}
	const { displayName, externalId, members } = parsed.data;
	return {
		displayName,
		externalId: externalId || null,
		members: members ? new Set(members.map((member) => member.value)) : null
	};
}

const MEMBER_PATH = /^members\[\s*value\s+eq\s+"([^"]*)"\s*\]$/i;

export function applyGroupPatch(current: GroupFields, body: unknown): GroupFields {
	const parsed = patchBody.safeParse(body);
	if (!parsed.success) throw new ScimError(400, 'invalidSyntax', 'Operations is required');

	let { displayName, externalId } = current;
	let members = new Set(current.members);

	function set(path: string, op: 'add' | 'replace', value: unknown) {
		const bare = path.startsWith(`${GROUP_SCHEMA}:`) ? path.slice(GROUP_SCHEMA.length + 1) : path;
		switch (bare.toLowerCase()) {
			case 'displayname': {
				const name = userName.safeParse(value);
				if (!name.success) throw new ScimError(400, 'invalidValue', 'displayName must be a string');
				displayName = name.data;
				return;
			}
			case 'externalid': {
				const id = optionalText.safeParse(value);
				if (!id.success) throw new ScimError(400, 'invalidValue', 'externalId must be a string');
				externalId = id.data || null;
				return;
			}
			case 'members': {
				const named = readMembers(value);
				members = op === 'replace' ? new Set(named) : new Set([...members, ...named]);
			}
		}
	}

	function remove(path: string | undefined, value: unknown) {
		if (path === undefined) throw new ScimError(400, 'noTarget', 'remove needs a path');
		const bare = path.startsWith(`${GROUP_SCHEMA}:`) ? path.slice(GROUP_SCHEMA.length + 1) : path;
		const one = MEMBER_PATH.exec(bare);
		if (one) {
			members.delete(one[1]!.toLowerCase());
			return;
		}
		switch (bare.toLowerCase()) {
			case 'displayname':
				throw new ScimError(400, 'mutability', 'displayName cannot be removed');
			case 'externalid':
				externalId = null;
				return;
			case 'members':
				// Entra ID names the members to remove in the value; without one, all of them go.
				if (value === undefined || value === null) members.clear();
				else for (const id of readMembers(value)) members.delete(id);
				return;
			default:
				// Ignoring it would report a removal that did not happen.
				if (/^members\b/i.test(bare)) {
					throw new ScimError(400, 'invalidPath', 'only members[value eq "…"]');
				}
		}
	}

	for (const { op: written, path, value } of parsed.data.Operations) {
		const op = written.toLowerCase();
		if (op === 'remove') {
			remove(path, value);
		} else if (op === 'add' || op === 'replace') {
			if (path !== undefined) {
				set(path, op, value);
			} else if (typeof value === 'object' && value !== null) {
				for (const [name, item] of Object.entries(value)) set(name, op, item);
			} else {
				throw new ScimError(400, 'invalidValue', 'an operation without a path needs an object');
			}
		} else {
			throw new ScimError(400, 'invalidSyntax', `unsupported op: ${written}`);
		}
	}

	return { displayName, externalId, members };
}

export interface GroupFilter {
	attribute: 'displayName' | 'externalId';
	value: string;
}

const GROUP_FILTER = /^\s*(displayName|externalId)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

export function parseGroupFilter(filter: string | null): GroupFilter | null {
	if (filter === null || filter.trim() === '') return null;

	const match = GROUP_FILTER.exec(filter);
	if (!match) throw new ScimError(400, 'invalidFilter', 'only displayName eq and externalId eq');

	return {
		attribute: match[1]!.toLowerCase() === 'displayname' ? 'displayName' : 'externalId',
		value: match[2]!.replace(/\\(.)/g, '$1')
	};
}

/** Entra ID asks for a group without its members, which can be thousands. */
export function membersExcluded(params: URLSearchParams): boolean {
	return (params.get('excludedAttributes') ?? '')
		.split(',')
		.some((name) => name.trim().toLowerCase() === 'members');
}

export interface UserFilter {
	attribute: 'userName' | 'externalId';
	value: string;
}

const FILTER = /^\s*(userName|externalId)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

export function parseFilter(filter: string | null): UserFilter | null {
	if (filter === null || filter.trim() === '') return null;

	const match = FILTER.exec(filter);
	if (!match) throw new ScimError(400, 'invalidFilter', 'only userName eq and externalId eq');

	return {
		attribute: match[1]!.toLowerCase() === 'username' ? 'userName' : 'externalId',
		value: match[2]!.replace(/\\(.)/g, '$1')
	};
}

export function parsePaging(params: URLSearchParams): { startIndex: number; count: number } {
	const startIndex = Number.parseInt(params.get('startIndex') ?? '1', 10);
	const count = Number.parseInt(params.get('count') ?? String(MAX_PAGE_SIZE), 10);

	// Capped because it becomes an OFFSET, which fails past Postgres's bigint range.
	return {
		startIndex:
			Number.isFinite(startIndex) && startIndex >= 1 ? Math.min(startIndex, MAX_START_INDEX) : 1,
		count: Number.isFinite(count) ? Math.min(Math.max(count, 0), MAX_PAGE_SIZE) : MAX_PAGE_SIZE
	};
}
