import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { REVISE_API } from '../model/revise';
import type { TranscriptFrame, TranscriptRow } from '../model/reviseTranscript';
import { EditPatchPreview, editResultPreview } from './EditPatchPreview';
import { ScoreToolPreview, scoreToolView } from './ScoreToolPreview';

type Tool = Extract<TranscriptRow, { kind: 'call' }>;
type Result = Extract<TranscriptRow, { kind: 'result' }>;
type Slot = NonNullable<TranscriptFrame['tools']>[number];
const MAX_ROWS = 500;

function ToolCall({ call, result, slot, drafting }: { call: Tool; result?: Result; slot?: Slot; drafting: boolean }) {
  const status = result ? (result.failed ? 'Error' : 'Done') : call.interrupted ? 'Interrupted' : drafting ? 'Writing…'
    : slot?.status === 'pending' ? 'Queued' : slot?.status === 'done' ? 'Done' : slot ? 'Running…' : 'No result';
  const output = result?.text ?? slot?.output;
  const score = useMemo(() => scoreToolView(call.name, call.args, output, result?.failed), [call.name, call.args, output, result?.failed]);
  const edit = call.name === 'edit';
  const preview = (score?.summary || (edit && editResultPreview(output)) || output || call.args).replace(/\s+/g, ' ').trim();
  return (
    <details className={`agent-tool${result?.failed ? ' agent-tool-error' : ''}`}>
      <summary><code>{call.name}</code><span className="agent-tool-status">{status}</span>
        <span className="agent-tool-preview" aria-hidden="true">{drafting && preview.length > 120 ? `…${preview.slice(-120)}` : preview.slice(0, 120)}</span>
      </summary>
      <div className="agent-tool-detail">
        {score ? <ScoreToolPreview view={score} /> : <>
          {edit ? <EditPatchPreview args={call.args} drafting={drafting} /> : <><span>Arguments</span><pre>{call.args}</pre></>}
          {output && <><span>{result?.failed ? 'Error' : 'Result'}</span><pre>{output}</pre></>}
        </>}
      </div>
    </details>
  );
}

export function AgentTranscript({ sessionId }: { sessionId: string }) {
  const [trace, setTrace] = useState<TranscriptFrame>({ entries: [] });
  const [connection, setConnection] = useState<'connecting' | 'online' | 'reconnecting' | 'offline'>('connecting');
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    const source = new EventSource(`${REVISE_API}/sessions/${sessionId}/transcript`);
    source.onopen = () => setConnection('online');
    source.onerror = () => setConnection(source.readyState === EventSource.CLOSED ? 'offline' : 'reconnecting');
    source.onmessage = ({ data }) => {
      const frame: TranscriptFrame = JSON.parse(data);
      if (frame.unavailable || frame.ended) source.close();
      setTrace(previous => {
        const entries = frame.reset ? frame.entries : [...previous.entries, ...frame.entries];
        return { ...frame, entries: entries.slice(-MAX_ROWS),
          earlier: (frame.reset ? frame.earlier : previous.earlier) || entries.length > MAX_ROWS };
      });
    };
    return () => source.close();
  }, [sessionId]);

  useLayoutEffect(() => {
    const node = scroll.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [trace]);

  const results = new Map<string, Result>(trace.entries.flatMap(row => row.kind === 'result' ? [[`call:${row.callId}`, row] as const] : []));
  const slots = new Map(trace.tools?.map(slot => [slot.id, slot]));
  const draft = trace.draft ?? [];
  const writing = new Set(draft.filter(row => row.kind === 'call').map(row => row.id));
  const rows = [...trace.entries, ...draft];
  const calls = new Set(rows.filter(row => row.kind === 'call').map(row => row.id));
  const status = trace.unavailable ? 'Legacy backend' : trace.ended ? 'Ended' : connection === 'online'
    ? (trace.busy ? 'Live' : 'Idle') : { connecting: 'Connecting…', reconnecting: 'Reconnecting…', offline: 'Disconnected' }[connection];

  return (
    <aside className="agent-transcript" data-agent-transcript aria-label="Agent transcript">
      <header><h2>Agent transcript</h2><span role="status" className={trace.busy && connection === 'online' ? 'agent-live' : 'dim'}>{status}</span></header>
      <div className="agent-log" role="log" aria-live="off" tabIndex={0} aria-label="Conversation"
        ref={scroll} onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32; }}>
        {trace.unavailable ? <p className="dim">Enable <code>REVISE_BACKEND=durable</code> to see the live transcript.</p>
          : !rows.length && <p className="dim">{trace.busy ? 'The agent is working…' : 'Paint a mood to start the conversation.'}</p>}
        {trace.earlier && <p className="dim">Showing recent transcript entries.</p>}
        {rows.map(row => {
          if (row.kind === 'call') return <ToolCall key={row.id} call={row} result={results.get(row.id)} slot={slots.get(row.id)} drafting={writing.has(row.id)} />;
          if (row.kind === 'result') return calls.has(`call:${row.callId}`) ? null
            : <details key={row.id} className="agent-tool"><summary><code>{row.name}</code> {row.failed ? 'Error' : 'Result'}</summary><pre>{row.text}</pre></details>;
          return <div className={`agent-message agent-${row.kind}`} key={row.id}>
            <b>{row.kind === 'paint' ? 'Paint goal' : 'Agent'}</b><p>{row.text}</p>
          </div>;
        })}
        {trace.busy && rows.length > 0 && !draft.length && !slots.size && <p className="dim">Waiting for agent output…</p>}
      </div>
    </aside>
  );
}
