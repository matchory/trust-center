import { getContext, setContext } from 'svelte';

/**
 * What a `Field` tells the control inside it: the ids of its hint and its
 * error line, for `aria-describedby`. A context rather than a prop, because
 * the control is the caller's snippet and `Field` cannot reach its attributes;
 * `Input`, `Select`, `Textarea` and `ColorInput` read it. A getter, so a
 * field whose error appears while the person types updates the control too.
 */
export interface FieldDescription {
	readonly describedBy: string | undefined;
}

const KEY = Symbol('field-description');

export const setFieldDescription = (description: FieldDescription) => setContext(KEY, description);

export const getFieldDescription = () => getContext<FieldDescription | undefined>(KEY);
