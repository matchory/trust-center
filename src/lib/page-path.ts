import type { PageRouteId, Path, PathnameWithSearchOrHash } from '$app/types';

type WithoutGroup<Id> = Id extends `/(${string})${infer Rest}`
	? Rest extends ''
		? '/'
		: Rest
	: Id;

/** The path of a page that takes no parameters, without a locale. */
export type PagePath = WithoutGroup<Exclude<PageRouteId, `${string}[${string}`>>;

type ListOf<Id> = Id extends `${infer List}/[id=uuid]` ? WithoutGroup<List> : never;

/** The path of a page whose items have pages below it. */
export type ListPath = ListOf<PageRouteId>;

/** Any path of the app, for one kept as data. `/admin/faq/nwe` passes, as `nwe` could be an id. */
export type AppPath = `/${PathnameWithSearchOrHash}`;

type PathOf<Link> = Link extends `/${infer Rest}`
	? Rest extends `${infer Before}?${string}` | `${infer Before}#${string}`
		? Before
		: Rest
	: never;

/** `Link` if it leads somewhere. Refuses `/admin/faq/nwe`: only an interpolated value is an id. */
export type Existing<Link> = Link extends AppPath
	? Extract<Path, PathOf<Link>> extends never
		? never
		: Link
	: never;
