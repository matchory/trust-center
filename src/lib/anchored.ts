// Through the CSSOM: the CSP's `style-src 'self'` refuses a `style` attribute.
export const anchored =
	(property: 'anchor-name' | 'position-anchor', name: string) => (element: HTMLElement) => {
		element.style.setProperty(property, `--${name}`);
	};
