import type { RouteId } from '$app/types';

/** Collected in `Found`, as a tail call: any other recursion stops at fifty characters. */
type Beginnings<
	Id extends string,
	Read extends string = '',
	Found = never
> = Id extends `${infer Next}${infer Rest}`
	? Beginnings<Rest, `${Read}${Next}`, Found | `${Read}${Next}`>
	: Found;

/** What at least one route id begins with: `'/api/v2/' satisfies RoutePrefix`. */
export type RoutePrefix = Beginnings<RouteId>;
