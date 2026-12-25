import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Put before a command, it and what it starts are told of no network interface coming or going. */
export const WITHOUT_NETLINK = [
	'perl',
	fileURLToPath(new URL('./no-netlink.pl', import.meta.url))
] as const;

/** Empty where the kernel or the machine has no such filter, which only Linux needs. */
export function withoutNetlink(): readonly string[] {
	if (process.platform !== 'linux') return [];
	const [perl, script] = WITHOUT_NETLINK;
	const tried = spawnSync(perl, [script, 'true'], { encoding: 'utf8' });
	if (tried.status === 0) return WITHOUT_NETLINK;
	const reason = tried.stderr?.trim() || tried.error?.message;
	console.warn(`e2e: a container starting or stopping can fail a page load (${reason})`);
	return [];
}
