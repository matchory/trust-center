import type { PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../../src/lib/server/db';

/** A handle whose every insert into `table` fails, inside a transaction too. */
export function failingInsert(db: Db, table: PgTable): Db {
	const wrap = <T extends object>(handle: T): T =>
		new Proxy(handle, {
			get(target, property, receiver) {
				const value = Reflect.get(target, property, receiver) as unknown;
				if (property === 'insert') {
					return (into: unknown) => {
						if (into === table) throw new Error('insert refused');
						return (value as (into: unknown) => unknown).call(receiver, into);
					};
				}
				if (property === 'transaction') {
					return (run: (tx: object) => unknown, config?: unknown) =>
						(value as (run: (tx: object) => unknown, config?: unknown) => unknown).call(
							target,
							(tx: object) => run(wrap(tx)),
							config
						);
				}
				return value;
			}
		});

	return wrap(db);
}
