/**
 * The text bounds the operations enforce (`ops/content/shared.ts`), here so a
 * console form can set the same `maxlength` the operation would refuse past:
 * a component may not import `#lib/server/**`.
 */

/** A translated field: an FAQ answer, a control's description. */
export const TRANSLATION_MAX = 20_000;
/** A label a list prints on one line: a framework, an issuer. */
export const SHORT_TEXT_MAX = 200;
