import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookupMoodWord } from '../config/moodWords';
import { findMood } from './findMood';

const respond = (status: number, body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

afterEach(() => vi.unstubAllGlobals());

describe('findMood', () => {
  it('returns the model placement', async () => {
    respond(200, { name: 'furtive', v: -0.3, a: 0.1, t: 0.7, reason: 'Quiet but unresolved.' });
    expect(await findMood('museum heist')).toEqual({
      point: { v: -0.3, a: 0.1, t: 0.7 }, name: 'furtive', reason: 'Quiet but unresolved.', modelError: '',
    });
  });

  it('falls back to the word list without a model', async () => {
    respond(503, { error: 'no key' });
    const found = await findMood('eerie');
    expect(found.point).toEqual(lookupMoodWord('eerie'));
    expect(found.modelError).toBe('no key');
  });

  it('reports text it cannot place', async () => {
    respond(503, { error: 'no key' });
    expect((await findMood('qwzx')).point).toBeNull();
  });
});
