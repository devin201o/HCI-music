import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['', true, false, true],
  ['?mode=revise', true, false, true],
  ['?mode=procedural', false, false, false],
  ['?mode=wizard', false, true, true],
] as const)('selects the editor and audio mode for /%s', async (search, revise, wizard, fixed) => {
  vi.stubGlobal('window', { location: { search } });
  vi.resetModules();
  const { reviseMode, wizardMode, fixedMode } = await import('./wizard');
  expect({ reviseMode, wizardMode, fixedMode }).toEqual({ reviseMode: revise, wizardMode: wizard, fixedMode: fixed });
});
