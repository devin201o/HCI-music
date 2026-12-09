import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { explainRevisionError, type EditRequest } from '../model/revise';
import { InvalidPatch, proposeEdit } from './reviseAgent';
import { ReviseAudit } from './reviseAudit';

it('appends complete JSON records in order, including after a restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'arc-audit-test-'));
  const path = join(dir, 'audit', 'revise.log');
  try {
    const audit = new ReviseAudit(path);
    const raw = 'Full response\n' + 'a'.repeat(90_000) + '\n';
    await Promise.all([audit.append('llm.request', { attempt: 1 }), audit.append('llm.response', { raw })]);
    const before = await readFile(path, 'utf8');
    await new ReviseAudit(path).append('server.start');
    const after = await readFile(path, 'utf8');
    expect(after.startsWith(before)).toBe(true);
    const rows = after.trimEnd().split('\n').map((line) => JSON.parse(line));
    expect(rows.map((row) => row.event)).toEqual(['llm.request', 'llm.response', 'server.start']);
    expect(rows[1].raw).toBe(raw);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  } finally { await rm(dir, { force: true, recursive: true }); }
});

it('records the actual prompt, repair context and raw failed response without the authorization header', async () => {
  const raw = '{"choices":[{"message":{"content":"not a patch"}}],"usage":{"total_tokens":123}}\n';
  const fetch = vi.fn(async (_url: URL, _request: RequestInit) => new Response(raw));
  vi.stubGlobal('fetch', fetch);
  const log = vi.fn(async (_event: string, _data: object) => {});
  const intent: EditRequest = { sessionId: 's', requestId: 'r', baseRevision: 'original', startTick: 0, endTick: 960,
    target: { v: 0.1, a: -0.1, t: 0.5 } };
  const secret = 'test-api-key-not-for-audit';
  try {
    await expect(proposeEdit({ model: 'fixture', key: secret, baseUrl: 'http://localhost/v1' }, intent,
      { bpm: 120, ppq: 480, lengthTicks: 960, tracks: [{ id: 'Clarinet' }] }, ['nearby cue'], new AbortController().signal,
      log, 'body occupies 720 ticks; expected 960')).rejects.toBeInstanceOf(InvalidPatch);
    expect(log.mock.calls[0]).toEqual(['llm.request', expect.objectContaining({ payload: JSON.parse(String(fetch.mock.calls[0][1].body)) })]);
    expect(log.mock.calls[1]).toEqual(['llm.response', expect.objectContaining({ raw, status: 200 })]);
    expect(JSON.stringify(log.mock.calls)).toContain('nearby cue');
    expect(JSON.stringify(log.mock.calls)).toContain('body occupies 720 ticks; expected 960');
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  } finally { vi.unstubAllGlobals(); }
});

it('explains the reported duration mismatch in seconds without pretending the take changed', () => {
  expect(explainRevisionError('The agent could not fit a valid edit: Clarinet: body occupies 17280 ticks; expected 15840'))
    .toContain('18 s for Clarinet, but your selection is 16.5 s. The current take is unchanged.');
});
