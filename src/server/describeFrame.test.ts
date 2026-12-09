import { describe, expect, it } from 'vitest';
import { checkFrame, MAX_FRAME_WORDS, parseDescription } from './describeFrame';

const chat = (content: string) => ({ choices: [{ message: { content } }] });

describe('describeFrame', () => {
  it('accepts only image data URLs', () => {
    expect(checkFrame('data:image/jpeg;base64,/9j/AA==')).toBe('data:image/jpeg;base64,/9j/AA==');
    expect(() => checkFrame('https://example.com/a.jpg')).toThrow();
    expect(() => checkFrame('data:text/html;base64,PGI+')).toThrow();
    expect(() => checkFrame(42)).toThrow();
  });

  it('reads chat-completions and Responses replies', () => {
    expect(parseDescription(chat('{"description":"A  rainy street\\nat night."}'))).toBe('A rainy street at night');
    expect(parseDescription({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"description":"A beach."}' }] }] }))
      .toBe('A beach');
    expect(() => parseDescription(chat('{"description":""}'))).toThrow();
    expect(() => parseDescription(chat('not json'))).toThrow();
  });

  it('keeps one phrase of at most ten words', () => {
    expect(parseDescription(chat('{"description":"Woman waiting on a platform. A train arrives! Rain falls."}')))
      .toBe('Woman waiting on a platform');
    expect(parseDescription(chat('{"description":"Quiet kitchen at 6.30 in the morning"}'))).toBe('Quiet kitchen at 6.30 in the morning');
    // Cut at ten words, then drop the dangling "a" and the trailing comma.
    expect(parseDescription(chat('{"description":"Rain-soaked city street at night, lone figure walking past a neon sign"}')))
      .toBe('Rain-soaked city street at night, lone figure walking past');
    const long = parseDescription(chat(JSON.stringify({ description: 'word '.repeat(30) })));
    expect(long.split(' ')).toHaveLength(MAX_FRAME_WORDS);
  });
});
