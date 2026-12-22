export type RestMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface RestBinding {
	operation: string;
	method: RestMethod;
	/** Relative to `/api/v2`; `{x}` names the operation's input field `x`. */
	path: string;
	/** A multipart write: the adapter turns the `file` part into these two input fields. */
	upload?: { part: 'file'; content: 'contentBase64'; filename: 'filename' };
}

const bind = (operation: string, method: RestMethod, path: string): RestBinding => ({
	operation,
	method,
	path
});

// Every `*.update` input requires every field, so updates are `PUT` (a full
// replacement) and never `PATCH`, which would promise a partial one.
function collection(name: string, prefix: string, options: { get: boolean; delete: boolean }) {
	const bindings = [bind(`${name}.list`, 'GET', prefix), bind(`${name}.create`, 'POST', prefix)];
	if (options.get) bindings.push(bind(`${name}.get`, 'GET', `${prefix}/{id}`));
	bindings.push(bind(`${name}.update`, 'PUT', `${prefix}/{id}`));
	if (options.delete) bindings.push(bind(`${name}.delete`, 'DELETE', `${prefix}/{id}`));
	return bindings;
}

const translatable = (name: string, prefix: string, remove = true) => [
	...collection(name, prefix, { get: true, delete: remove }),
	bind(`${name}.set_translations`, 'PUT', `${prefix}/{id}/translations`)
];

export const REST_BINDINGS: readonly RestBinding[] = [
	...translatable('controls', '/controls'),
	...translatable('certifications', '/certifications'),
	bind('certifications.reorder', 'PUT', '/certifications/order'),
	...translatable('subprocessors', '/subprocessors'),
	bind('subprocessors.reorder', 'PUT', '/subprocessors/order'),
	bind('subprocessors.set_logo', 'PUT', '/subprocessors/{id}/logo'),
	...translatable('posture', '/posture'),
	bind('posture.reorder', 'PUT', '/posture/order'),
	...translatable('updates', '/updates'),
	...translatable('documents', '/documents'),
	bind('documents.pin', 'PUT', '/documents/pins'),
	...translatable('answers', '/answers'),
	...translatable('agreements', '/agreements', false),
	...collection('control_groups', '/control-groups', { get: false, delete: true }),
	bind('control_groups.reorder', 'PUT', '/control-groups/order'),
	bind('controls.reorder', 'PUT', '/control-groups/{groupId}/controls/order'),
	...collection('document_categories', '/document-categories', { get: false, delete: true }),
	bind('document_categories.reorder', 'PUT', '/document-categories/order'),
	bind('documents.reorder', 'PUT', '/document-categories/{categoryId}/documents/order'),
	...collection('answer_categories', '/answer-categories', { get: false, delete: true }),
	bind('answer_categories.reorder', 'PUT', '/answer-categories/order'),
	bind('answers.reorder', 'PUT', '/answer-categories/{categoryId}/answers/order'),

	bind('documents.set_status', 'PUT', '/documents/{id}/status'),
	{
		...bind('documents.upload_file', 'POST', '/documents/{documentId}/files'),
		upload: { part: 'file', content: 'contentBase64', filename: 'filename' }
	},
	bind('documents.delete_file', 'DELETE', '/documents/{documentId}/files/{fileId}'),

	bind('answers.search', 'POST', '/answers/search'),
	bind('answers.import', 'POST', '/answers/import'),
	bind('answers.list_gaps', 'GET', '/answers/gaps'),
	bind('answers.report_gap', 'POST', '/answers/gaps'),
	bind('answers.dismiss_gap', 'DELETE', '/answers/gaps/{id}'),
	bind('answers.mark_reviewed', 'POST', '/answers/{id}/review'),
	bind('answers.set_auto_send', 'PUT', '/answers/{id}/auto-send'),
	bind('answers.add_variant', 'POST', '/answers/{id}/variants'),
	bind('answers.delete_variant', 'DELETE', '/answers/{id}/variants/{variantId}'),
	bind('answers.set_references', 'PUT', '/answers/{id}/references'),
	bind('answers.set_framework_refs', 'PUT', '/answers/{id}/framework-refs'),
	bind('answers.record_outcome', 'POST', '/answers/{answerId}/outcomes'),

	bind('agreements.create_version', 'POST', '/agreements/{templateId}/versions'),
	bind('agreements.set_body', 'PUT', '/agreement-versions/{versionId}/body'),
	bind('agreements.publish_version', 'POST', '/agreement-versions/{versionId}/publish'),
	bind('agreements.retire_version', 'POST', '/agreement-versions/{versionId}/retire'),

	bind('pending_actions.get', 'GET', '/pending-actions/{id}')
];

/** Operations deliberately without an HTTP binding; none in S1a. */
export const NOT_OVER_HTTP: readonly string[] = [];

export function pathParams(path: string): string[] {
	return [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!);
}

const isParam = (segment: string) => segment.startsWith('{') && segment.endsWith('}');

// A path is a leading slash and non-empty segments: a trailing slash or a
// doubled one names no route, so it is not quietly folded onto one.
function segmentsOf(path: string): string[] | null {
	if (!path.startsWith('/')) return null;
	const segments = path.slice(1).split('/');
	return segments.some((segment) => segment === '') ? null : segments;
}

const templates = REST_BINDINGS.map((binding) => ({
	binding,
	segments: binding.path.slice(1).split('/')
}));

/**
 * Finds the binding for a request. Per position a literal segment beats a
 * parameter, so `/answers/gaps` is the gaps list and never `answers.get` for
 * an id of `gaps`. A parameter is not decoded or checked here: the
 * operation's input validates it.
 */
export function matchRoute(
	method: string,
	path: string
): { binding: RestBinding; params: Record<string, string> } | { allow: RestMethod[] } | null {
	const segments = segmentsOf(path);
	if (!segments) return null;

	const candidates = templates.filter(
		(template) =>
			template.segments.length === segments.length &&
			template.segments.every((part, index) => isParam(part) || part === segments[index])
	);
	if (candidates.length === 0) return null;

	// The template whose literals come earliest wins at the first position
	// where the candidates differ, so compare position by position.
	const best = (list: typeof candidates) => {
		let winner = list[0]!;
		for (const candidate of list.slice(1)) {
			for (let index = 0; index < segments.length; index++) {
				const a = isParam(winner.segments[index]!);
				const b = isParam(candidate.segments[index]!);
				if (a === b) continue;
				if (a) winner = candidate;
				break;
			}
		}
		return winner;
	};

	// The path is chosen first and the method second: `PUT /answers/gaps` is a
	// 405 on the gaps path, never `answers.update` for an id of `gaps`.
	const winner = best(candidates);
	const onPath = candidates.filter(
		(template) => template.segments.join('/') === winner.segments.join('/')
	);
	const match = onPath.find((template) => template.binding.method === method);
	if (!match) return { allow: [...new Set(onPath.map((template) => template.binding.method))] };

	const params: Record<string, string> = {};
	match.segments.forEach((part, index) => {
		if (isParam(part)) params[part.slice(1, -1)] = segments[index]!;
	});
	return { binding: match.binding, params };
}
