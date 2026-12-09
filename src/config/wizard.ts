// Revise is the default, including for existing ?mode=revise links.
const mode = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('mode') : null;
export const wizardMode = mode === 'wizard';
export const reviseMode = !wizardMode && mode !== 'procedural';
export const fixedMode = wizardMode || reviseMode;
export const wizardAsset = (name: string) => `${import.meta.env.BASE_URL}wizard/${name}`;
