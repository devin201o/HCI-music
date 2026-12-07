import { memo } from 'react';
import { paintTime, TICKS_PER_SECOND } from '../model/revise';
import { MOOD_PREFIX, ORIGINAL_SCORE_FILE, parseMoodLine } from '../model/scoreMood';
import { ACTUALIZE_TENSION_GOAL, TENSION_REQUEST_PREFIX } from '../model/tensionCurve';

function json(text?: string): unknown {
  if (text === undefined) return;
  try { return JSON.parse(text); }
  catch { /* Tool text and partially available arguments also have a plain fallback. */ }
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
const text = (value: unknown) => typeof value === 'string' ? value : undefined;
const pluralIssues = (count: number) => `${count} lint ${count === 1 ? 'issue' : 'issues'}`;

function parseRead(output?: string) {
  if (!output) return;
  const [header, ...body] = output.split('\n');
  const info = /^(phraseslices_score(?:\.original)?\.txt) (?:version (\d+)|reference), lines (\d+)-(\d+)\/(\d+); nextLine (\d+|EOF)$/.exec(header);
  if (!info) return;
  const [, filename, version, from, to, total, next] = info;
  const clocks = body.find(line => line.startsWith('Writable slices '));
  const slices = json(clocks?.replace(/^Writable slices \(start tick, end tick, header line, phrase\): /, ''));
  const lines = body.flatMap(line => {
    const match = /^(\d+)([ *]) \| (.*)$/.exec(line);
    return match ? [{ number: match[1], writable: match[2] === '*', source: match[3] }] : [];
  });
  return { filename, version, from, to, total, next, lines, slices: Array.isArray(slices) ? slices.length : 0,
    truncated: output.endsWith('… (truncated)') };
}

function parseRejection(output?: string) {
  const result = object(json(output));
  const version = integer(result?.version), count = integer(result?.count);
  if (result?.sealed !== false || version === undefined || count === undefined || !Array.isArray(result.diagnostics)) return;
  const diagnostics = result.diagnostics.flatMap(value => {
    const d = object(value), message = text(d?.message);
    if (!d || !message) return [];
    const slice = object(d.slice);
    const start = integer(slice?.startTick), end = integer(slice?.endTick);
    const line = integer(d.line);
    return [{ message, location: [text(d.instrument), text(d.phrase),
      start !== undefined && end !== undefined ? `${paintTime(start)}–${paintTime(end)}` : undefined,
      line !== undefined ? `${d.source === 'parent' ? 'parent ' : ''}line ${line}` : undefined].filter(Boolean).join(' · '),
      rule: text(d.code)?.replaceAll('-', ' ') }];
  });
  return { version, count, diagnostics };
}

export function scoreToolView(name: string, args: string, output?: string, failed = false) {
  if (name !== 'read' && name !== 'goal_complete') return;
  const params = object(json(args));
  if (name === 'read') {
    const start = integer(params?.startLine);
    const file = params?.filename === ORIGINAL_SCORE_FILE ? 'reference' : 'draft';
    const request = start ? `Read ${file} from line ${start}` : `Read the painted passage · ${file}`;
    const excerpt = parseRead(output);
    return { kind: 'read' as const, request, excerpt, args, output, failed,
      summary: excerpt ? `Lines ${excerpt.from}–${excerpt.to} · ${excerpt.version ? `draft v${excerpt.version}` : 'original reference'}` : failed ? 'Could not read the score' : request };
  }
  const version = integer(params?.expectedVersion);
  const request = version === undefined ? 'Validate the draft' : `Validate draft v${version}`;
  const sealed = !failed && output?.match(/^Sealed version (\d+)\./)?.[1];
  const rejection = parseRejection(output);
  return { kind: 'complete' as const, request, sealed, rejection, args, output, failed,
    summary: sealed ? `Draft v${sealed} sealed` : rejection ? `Not sealed · ${pluralIssues(rejection.count)}`
      : failed ? 'Could not seal the draft' : request };
}

// Keep reference notes readable in the excerpt; the raw score lines are still below it.
function scoreLine(source: string) {
  if (source.startsWith(TENSION_REQUEST_PREFIX)) {
    const request = object(json(source.slice(TENSION_REQUEST_PREFIX.length)));
    if (request?.kind === ACTUALIZE_TENSION_GOAL && Array.isArray(request.tension)) {
      return ['@user_request · drawn tension', ...request.tension.flatMap(point => {
        const d = object(point), tick = integer(d?.tick);
        return tick !== undefined && typeof d?.t === 'number' ? [`${paintTime(tick)} · T ${d.t}`] : [];
      })].join('\n');
    }
  }
  if (source.startsWith(MOOD_PREFIX)) {
    try {
      const { startTick, endTick, keyframes } = parseMoodLine(source);
      return [`@mood · ${paintTime(startTick)}–${paintTime(endTick)}`, ...keyframes.map(frame =>
        `${paintTime(Math.round(frame.time_seconds * TICKS_PER_SECOND))} · V ${frame.valence}  A ${frame.arousal}  T ${frame.tension}`)].join('\n');
    } catch {
      const data = object(json(source.slice(MOOD_PREFIX.length)));
      return Array.isArray(data?.anchors) && !data.anchors.length ? '@mood · awaiting anchors' : source;
    }
  }
  const entry = /^\s*(?:;\s*#\s*)?@(frame|trajectory)\s+(.*)$/.exec(source);
  if (!entry) return source;
  const data = object(json(entry[2]));
  if (!data) return source;
  if (entry[1] === 'trajectory') return `@trajectory · ${text(data.summary) ?? 'Original reference'}`;
  const time = typeof data.time_seconds === 'number' ? paintTime(Math.round(data.time_seconds * TICKS_PER_SECOND)) : undefined;
  return ['@frame', time, text(data.description)].filter(Boolean).join(' · ');
}

type View = NonNullable<ReturnType<typeof scoreToolView>>;
export const ScoreToolPreview = memo(function ScoreToolPreview({ view }: { view: View }) {
  const excerpt = view.kind === 'read' ? view.excerpt : undefined;
  const sealed = view.kind === 'complete' && view.sealed;
  const rejection = view.kind === 'complete' ? view.rejection : undefined;
  return <>
    {excerpt ? <div className="agent-patch agent-score-excerpt">
      <header><code>{excerpt.filename}</code><span>{excerpt.version ? `Draft v${excerpt.version}` : 'Read-only reference'}</span></header>
      <div className="agent-score-meta">
        <span>Lines {excerpt.from}–{excerpt.to} of {excerpt.total}{excerpt.lines.some(line => +line.number > +excerpt.to) ? ' + goal records' : ''}</span>{excerpt.version && <b>* Editable</b>}
      </div>
      {excerpt.lines.map(line => <div key={line.number}
        className={`agent-score-line${line.writable ? ' writable' : ''}${/^\s*(?:phrase|slice)\s/.test(line.source) ? ' heading' : ''}`}>
        <span>{line.number}{line.writable ? '*' : ''}</span><code>{scoreLine(line.source)}</code>
      </div>)}
      <div className="agent-score-meta">
        <span>{excerpt.truncated ? 'Preview truncated' : excerpt.next === 'EOF' ? 'End of score' : `Next line: ${excerpt.next}`}</span>
        {excerpt.version && <span>{excerpt.slices} writable {excerpt.slices === 1 ? 'slice' : 'slices'}</span>}
      </div>
    </div> : view.kind === 'read' ? <>
      <div className="agent-score-status"><b>{view.summary}</b><p>{view.output ?? 'The score excerpt will appear here.'}</p></div>
    </> : <div className={`agent-score-status${sealed ? ' sealed' : view.failed ? ' blocked' : ''}`}>
      <b>{sealed ? `Draft v${sealed} sealed` : rejection ? `Draft v${rejection.version} not sealed` : view.summary}</b>
      {sealed ? <p>Score checks passed. The locked draft goes to rendering.</p> : rejection ? <>
        <ul>{rejection.diagnostics.map(({ message, location, rule }, i) => <li key={i}>
          {(location || rule) && <strong>{location || rule}</strong>}
          <span>{message}</span>
        </li>)}</ul>
        {rejection.count > rejection.diagnostics.length && <p>{pluralIssues(rejection.count - rejection.diagnostics.length)} not shown.</p>}
      </> : <p>{view.output ?? 'Check the score and lock this version only if it passes.'}</p>}
    </div>}
    <details className="agent-patch-extra"><summary>Raw tool data</summary>
      <pre>{view.args}</pre>{view.output && <pre>{view.output}</pre>}
    </details>
  </>;
});
