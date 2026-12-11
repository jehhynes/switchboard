/** The colour schemes the page follows, each with its own background image, Dim and Blur. */
export const BACKGROUND_SCHEMES = ['light', 'dark'] as const;

export type BackgroundScheme = (typeof BACKGROUND_SCHEMES)[number];
