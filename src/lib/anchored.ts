// Through the CSSOM: the CSP's `style-src 'self'` refuses a `style` attribute.
const set = (property: string, value: string) => (element: HTMLElement) => {
	element.style.setProperty(property, value);
};

/** Attachments that tie a popover to its trigger; `anchored-below` places it. */
export const anchorPair = (id: string) => ({
	trigger: set('anchor-name', `--${id}`),
	popover: set('position-anchor', `--${id}`)
});
