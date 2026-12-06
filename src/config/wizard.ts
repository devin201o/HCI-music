// Separate participant view so the normal editor remains unchanged.
const mode = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('mode') : null;
export const wizardMode = mode === 'wizard';
export const reviseMode = mode === 'revise';
export const fixedMode = wizardMode || reviseMode;
export const wizardAsset = (name: string) => `${import.meta.env.BASE_URL}wizard/${name}`;
