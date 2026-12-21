import type { GoogleFamily } from './google-fonts';

/**
 * The fifty most used Google Fonts families (by the metadata's popularity
 * rank, open-source families with an upright 400 only), as Google listed them
 * on 2026-12-21: what the picker offers when this server cannot fetch the
 * live list. Regenerate from `https://fonts.google.com/metadata/fonts` with
 * the same filter; `weights` are the ones among 300 to 700 the family has
 * upright, the weights the portal sets text in.
 */
export const FALLBACK_FAMILIES: GoogleFamily[] = [
	{ family: 'Roboto', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Google Sans', category: 'Sans Serif', weights: [400, 500, 600, 700] },
	{ family: 'Inter', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Open Sans', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Montserrat', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Poppins', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Noto Sans JP', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Lato', category: 'Sans Serif', weights: [300, 400, 700] },
	{ family: 'Arimo', category: 'Sans Serif', weights: [400, 500, 600, 700] },
	{ family: 'Roboto Condensed', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Roboto Mono', category: 'Monospace', weights: [300, 400, 500, 600, 700] },
	{ family: 'Oswald', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Noto Sans', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'DM Sans', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Playfair Display', category: 'Serif', weights: [400, 500, 600, 700] },
	{ family: 'Nunito', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Raleway', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Nunito Sans', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Manrope', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Outfit', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Roboto Slab', category: 'Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Plus Jakarta Sans', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Rubik', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Noto Sans KR', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Figtree', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Bebas Neue', category: 'Sans Serif', weights: [400] },
	{ family: 'Merriweather', category: 'Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Kanit', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Archivo', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Lora', category: 'Serif', weights: [400, 500, 600, 700] },
	{ family: 'JetBrains Mono', category: 'Monospace', weights: [300, 400, 500, 600, 700] },
	{ family: 'Work Sans', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Ubuntu', category: 'Sans Serif', weights: [300, 400, 500, 700] },
	{ family: 'Archivo Black', category: 'Sans Serif', weights: [400] },
	{ family: 'Noto Sans TC', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Prompt', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Barlow', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Saira', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'IBM Plex Sans', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Jost', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Black Ops One', category: 'Display', weights: [400] },
	{ family: 'Cormorant Garamond', category: 'Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Share Tech', category: 'Sans Serif', weights: [400] },
	{ family: 'Mulish', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'PT Sans', category: 'Sans Serif', weights: [400, 700] },
	{ family: 'Smooch Sans', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Source Sans 3', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Space Grotesk', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Quicksand', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] },
	{ family: 'Barlow Condensed', category: 'Sans Serif', weights: [300, 400, 500, 600, 700] }
];
