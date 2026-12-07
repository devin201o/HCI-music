import { memo, useMemo } from 'react';
import { paintTime } from '../model/revise';

type Replacement = { oldText?: string; newText?: string };
type Prediction = { tick: number; v: number; a: number; t: number };
type PatchArgs = { expectedVersion?: number; replacements?: unknown[]; prediction?: unknown[] | null };

export function editResultPreview(output?: string) {
  if (!output) return;
  try {
    const { saved, version, count } = JSON.parse(output) ?? {};
    if (saved === true && Number.isInteger(version) && Number.isInteger(count)) {
      return `Draft v${version} saved · ${count ? `${count} lint ${count === 1 ? 'issue' : 'issues'}` : 'lint clean'}`;
    }
  } catch { /* Not a structured edit result. */ }
}

function parsePatch(args: string): PatchArgs | undefined {
  try {
    const patch: PatchArgs | null = JSON.parse(args);
    if (patch && typeof patch === 'object' && !Array.isArray(patch) &&
      (patch.replacements === undefined || Array.isArray(patch.replacements))) return patch;
  } catch { /* A truncated transcript still has a raw preview. */ }
}

// Highlight changed musical tokens on single-line replacements. Bound the work for long streamed lines.
function tokenMarks(before: string, after: string) {
  const tokenize = (line: string) => line.match(/\s*\S+|\s+$/g) ?? [];
  const a = tokenize(before), b = tokenize(after);
  if (!a.length || !b.length || a.length * b.length > 16_384) return;
  const width = b.length + 1;
  const lcs = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    const p = i * width + j;
    lcs[p] = a[i] === b[j] ? 1 + lcs[p + width + 1] : Math.max(lcs[p + width], lcs[p + 1]);
  }
  const sameA = new Set<number>(), sameB = new Set<number>();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { sameA.add(i++); sameB.add(j++); }
    else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) i++;
    else j++;
  }
  const mark = (tokens: string[], same: Set<number>) => {
    const runs: { text: string; changed: boolean }[] = [];
    tokens.forEach((text, i) => {
      const changed = !same.has(i), last = runs.at(-1);
      if (last?.changed === changed) last.text += text;
      else runs.push({ text, changed });
    });
    return runs.map(({ text, changed }, i) => changed ? <mark key={i}>{text}</mark> : <span key={i}>{text}</span>);
  };
  return { before: mark(a, sameA), after: mark(b, sameB) };
}

function PatchHunk({ oldText, newText }: Replacement) {
  const lines = (text?: string) => text ? text.split('\n') : [];
  const before = lines(oldText), after = lines(newText);
  // Unchanged edges are context, not lines the agent has removed and reinserted.
  let head = 0, tail = 0;
  while (head < Math.min(before.length, after.length) && before[head] === after[head]) head++;
  while (head + tail < Math.min(before.length, after.length) && before.at(-tail - 1) === after.at(-tail - 1)) tail++;
  const removed = before.slice(head, before.length - tail), added = after.slice(head, after.length - tail);
  const marks = removed.length === 1 && added.length === 1 ? tokenMarks(removed[0], added[0]) : undefined;
  const row = (kind: 'context' | 'remove' | 'add', text: React.ReactNode, key: string) => (
    <div key={key} className={`agent-patch-line ${kind}`}>
      <span className="agent-patch-sign">{kind === 'remove' ? '−' : kind === 'add' ? '+' : ' '}</span><code>{text}</code>
    </div>
  );
  return (
    <div className="agent-patch-hunk">
      {head > 2 && row('context', '…', 'before-ellipsis')}
      {before.slice(Math.max(0, head - 2), head).map((line, i) => row('context', line, `before-${i}`))}
      {removed.map((line, i) => row('remove', marks?.before ?? line, `remove-${i}`))}
      {added.map((line, i) => row('add', marks?.after ?? line, `add-${i}`))}
      {tail > 0 && before.slice(before.length - tail, before.length - tail + 2).map((line, i) => row('context', line, `after-${i}`))}
      {tail > 2 && row('context', '…', 'after-ellipsis')}
    </div>
  );
}

const isPrediction = (value: unknown): value is Prediction => {
  if (!value || typeof value !== 'object') return false;
  const { tick, v, a, t } = value as Partial<Prediction>;
  return [tick, v, a, t].every(Number.isFinite);
};

export const EditPatchPreview = memo(function EditPatchPreview({ args, drafting }: { args: string; drafting: boolean }) {
  const patch = useMemo(() => parsePatch(args), [args]);
  if (!patch) return <><span>Arguments</span><pre>{args}</pre></>;
  const replacements = (patch.replacements ?? []).flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const { oldText, newText } = entry as Replacement;
    return typeof oldText === 'string' || typeof newText === 'string' ? [{
      oldText: typeof oldText === 'string' ? oldText : undefined, newText: typeof newText === 'string' ? newText : undefined,
    }] : [];
  });
  const prediction = Array.isArray(patch.prediction) ? patch.prediction.filter(isPrediction) : [];
  return <>
    <div className="agent-patch" aria-label="Proposed score patch">
      <header><code>phraseslices_score.txt</code>{Number.isInteger(patch.expectedVersion) && <span>Draft v{patch.expectedVersion}</span>}</header>
      {replacements.length ? replacements.map((replacement, i) => <PatchHunk key={i} {...replacement} />)
        : <p className="agent-patch-empty">{drafting ? 'Writing patch…' : 'No score replacements.'}</p>}
    </div>
    {prediction.length > 0 && <details className="agent-patch-extra"><summary>Predicted mood · {prediction.length} {prediction.length === 1 ? 'point' : 'points'}</summary>
      <pre>{prediction.map(p => `${paintTime(p.tick)}  V ${p.v}  A ${p.a}  T ${p.t}`).join('\n')}</pre>
    </details>}
    <details className="agent-patch-extra"><summary>Raw arguments</summary><pre>{args}</pre></details>
  </>;
});
