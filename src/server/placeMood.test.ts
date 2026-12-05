import { describe, expect, it } from 'vitest';
import { buildRequest, parseReply } from './placeMood';

const reply = (content: unknown) => ({ choices: [{ message: { content } }] });

describe('placeMood', () => {
  it('asks for strict JSON and gives the anchors as reference points', () => {
    const req = buildRequest('rainy sunday chase', 'some/model');
    expect(req.model).toBe('some/model');
    expect(req.response_format.json_schema.strict).toBe(true);
    expect(req.messages[0].content).toContain('triumphant: v 0.8, a 0.7, t 0.1');
    expect(req.messages[1].content).toBe('rainy sunday chase');
  });

  it('reads a JSON reply', () => {
    const p = parseReply(reply('{"name":"rainy chase","v":-0.3,"a":0.8,"t":0.7,"reason":"chase = high arousal"}'), 'x');
    expect(p).toEqual({ name: 'rainy chase', v: -0.3, a: 0.8, t: 0.7, reason: 'chase = high arousal' });
  });

  it('finds JSON wrapped in prose and clamps out-of-range values', () => {
    const p = parseReply(reply('Sure! {"name":"","v":3,"a":-2,"t":1.5,"reason":"x"} Hope that helps.'), 'fallback');
    expect(p).toMatchObject({ name: 'fallback', v: 1, a: -1, t: 1 });
  });

  it('rejects replies without a point', () => {
    expect(() => parseReply(reply('no idea'), 'x')).toThrow();
    expect(() => parseReply(reply('{"v":"high","a":0,"t":0}'), 'x')).toThrow();
    expect(() => parseReply({}, 'x')).toThrow();
  });
});
