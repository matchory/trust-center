import { getContext, setContext } from 'svelte';

/** A getter, so an error that appears while typing reaches the control too. */
export interface FieldDescription {
	readonly describedBy: string | undefined;
}

const KEY = Symbol('field-description');

export const setFieldDescription = (description: FieldDescription) => setContext(KEY, description);

export const getFieldDescription = () => getContext<FieldDescription | undefined>(KEY);
