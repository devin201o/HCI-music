import { TICKS_PER_SECOND, type RevisionMoodSpan } from '../model/revise';
import type { MoodTrajectory } from '../model/trajectory';
import { sampleMoodFrame } from './analyzeTake';

interface Span { startTick: number; endTick: number }
export interface PhraseSpan extends Span { name: string; referenceNotes?: string[] }
interface PhrasePart { id: string; body?: string; carryIn?: string[]; events?: [number, number, number, string][] }
export interface PhraseBlock extends PhraseSpan { readOnly: boolean; parts: PhrasePart[] }

interface ReferenceCue { atTick: number; description?: string; musicalEvidence?: string; uncertainAxes?: string[] }
export interface PromptPhrase extends Omit<PhraseBlock, 'referenceNotes'> {
  mood: { start: { v: number; a: number; t: number }; mid: { v: number; a: number; t: number } };
  referenceCues?: ReferenceCue[];
  originalNotes?: string[];
}

export function phrasePrompt(blocks: readonly PhraseBlock[], edit: Span, reference: MoodTrajectory, prior: readonly RevisionMoodSpan[]): PromptPhrase[] {
  const latest = [...prior].reverse();
  const descriptions = new Set(reference.keyframes.map((f) => f.description?.trim()));
  const moodAt = (tick: number) => {
    const take = latest.find((span) => span.startTick <= tick && tick < span.endTick);
    const { valence: v, arousal: a, tension: t } = sampleMoodFrame(take?.keyframes ?? reference.keyframes, tick / TICKS_PER_SECOND);
    return { v, a, t };
  };
  return blocks.map(({ referenceNotes, ...block }) => {
    const referenceCues: ReferenceCue[] = [];
    for (const frame of reference.keyframes) {
      const tick = Math.round(frame.time_seconds * TICKS_PER_SECOND);
      if (tick < block.startTick || tick >= block.endTick) continue;
      const nearby = tick >= edit.startTick - 4 * TICKS_PER_SECOND && tick <= edit.endTick + 4 * TICKS_PER_SECOND;
      const musicalEvidence = nearby ? frame.musical_evidence : undefined;
      if (frame.description || musicalEvidence) referenceCues.push({ atTick: tick - edit.startTick,
        description: frame.description, musicalEvidence,
        uncertainAxes: nearby && frame.uncertain_axes?.length ? frame.uncertain_axes : undefined });
    }
    // Most annotations duplicate trajectory descriptions; keep one timed copy of each cue.
    const originalNotes = [...new Set(referenceNotes?.filter((note) => !descriptions.has(note)))];
    return { ...block, startTick: block.startTick - edit.startTick, endTick: block.endTick - edit.startTick,
      mood: { start: moodAt(block.startTick), mid: moodAt((block.startTick + block.endTick) / 2) },
      ...(referenceCues.length ? { referenceCues } : {}), ...(originalNotes.length ? { originalNotes } : {}),
    };
  });
}

/** Reuse the parent's phrases outside the edited span; the accepted patch supplies the new boundaries. */
export function splicePhraseMap(parent: readonly PhraseSpan[], { startTick, endTick }: Span, lengths: readonly number[]): PhraseSpan[] {
  const before = parent.filter((p) => p.startTick < startTick).map((p) => ({ ...p, endTick: Math.min(p.endTick, startTick) }));
  const after = parent.filter((p) => p.endTick > endTick).map((p) => ({ ...p, startTick: Math.max(p.startTick, endTick) }));
  let cursor = startTick;
  const replacement = lengths.map((length) => {
    const start = cursor;
    cursor += length;
    const old = parent.find((p) => p.startTick <= start + length / 2 && start + length / 2 < p.endTick);
    const referenceNotes = [...new Set(parent.filter((p) => p.startTick < cursor && start < p.endTick).flatMap((p) => p.referenceNotes ?? []))];
    return { name: old?.name ?? 'revised-passage', startTick: start, endTick: cursor,
      ...(referenceNotes.length ? { referenceNotes } : {}) };
  });
  return [...before, ...replacement, ...after];
}
