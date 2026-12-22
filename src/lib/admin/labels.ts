/**
 * What a label picker's option says: the label's name, and its key beside it
 * when another label has the same name, since a select cannot show the key
 * as secondary text and two identical options cannot be told apart.
 */
export function labelOption(
	label: { key: string; name: string },
	all: readonly { key: string; name: string }[]
): string {
	const shared = all.some((other) => other.key !== label.key && other.name === label.name);
	return shared ? `${label.name} (${label.key})` : label.name;
}
