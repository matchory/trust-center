/** Fields that held something other than their default when the page started. */
export const typedEarly = new WeakSet<EventTarget>();

/** The default as the field shows it: a stored text can hold line breaks that a field rewrites. */
export const drawnValue = (field: HTMLInputElement | HTMLTextAreaElement) =>
	field instanceof HTMLTextAreaElement
		? field.defaultValue.replace(/\r\n?/g, '\n')
		: field.defaultValue.replace(/[\r\n]/g, '');

/** What was typed before hydration fired no event a parent could hear. */
export function announceTyped(field: HTMLInputElement | HTMLTextAreaElement): void {
	if (field.value === drawnValue(field)) return;
	typedEarly.add(field);
	field.dispatchEvent(new Event('input', { bubbles: true }));
}
