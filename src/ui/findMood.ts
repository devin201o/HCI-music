import type { MoodPoint } from '../config/moodSpace';
import { lookupMoodWord } from '../config/moodWords';
import type { PlacedMood } from '../server/placeMood';

export const MAX_MOOD_TEXT_LENGTH = 80;

export interface FoundMood {
  /** Null when neither the model nor the word list could place the text. */
  point: MoodPoint | null;
  /** The model's short label and reason; empty when the word list was used. */
  name: string;
  reason: string;
  /** Why the model was not used; empty when it was. */
  modelError: string;
}

/** Ask the model (dev server, see vite.config.ts); without a key or on any failure, use the word list. */
export async function findMood(text: string): Promise<FoundMood> {
  try {
    const res = await fetch('/api/place-mood', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
    const { v, a, t, name, reason }: PlacedMood = await res.json();
    return { point: { v, a, t }, name, reason, modelError: '' };
  } catch (err) {
    const modelError = err instanceof Error ? err.message : 'LLM request failed';
    return { point: lookupMoodWord(text) ?? null, name: '', reason: '', modelError };
  }
}
