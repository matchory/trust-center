export const LABEL_DESCRIPTION_MAX = 500;

export function labelOption(
	label: { key: string; name: string },
	all: readonly { key: string; name: string }[]
): string {
	const shared = all.some((other) => other.key !== label.key && other.name === label.name);
	return shared ? `${label.name} (${label.key})` : label.name;
}
