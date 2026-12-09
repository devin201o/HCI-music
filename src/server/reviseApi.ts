import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { access, link, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { Plugin } from 'vite';
import type { FramePreview } from '../analysis/framePreviewCache';
import { BASE_REVISION, GRID_TICKS, MAX_PAINT_PROMPT_LENGTH, MAX_PAINT_TICKS, REVISE_API, SCORE_END_TICK, TICKS_PER_SECOND, type EditRequest, type RevisionMoodSpan } from '../model/revise';
import { REPLAY_HEADER } from '../model/reviseReplay';
import { parsePhraseSliceTrajectory, type MoodTrajectory } from '../model/trajectory';
import { parseTensionCurve, TENSION_CURVE_HEADER } from '../model/tensionCurve';
import type { TranscriptFrame } from '../model/reviseTranscript';
import { analyzeTake, CONTEXT_SECONDS, surroundingMood } from './analyzeTake';
import { InvalidPatch, proposeEdit, type ScoreContext } from './reviseAgent';
import { checkModel } from './structuredLlm';
import { ReviseAudit, errorDetails } from './reviseAudit';
import { phrasePrompt, splicePhraseMap, type PhraseBlock, type PhraseSpan } from './revisePhrases';
import { AssessmentFailed, ReviseHttpError, ReviseJobs, type RunEdit } from './reviseJobs';

const exec = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId = (x: unknown): x is string => typeof x === 'string' && UUID.test(x);
const bounded = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && x >= lo && x <= hi;

export function validateIntent(raw: unknown, referenceSeconds: number): EditRequest {
  if (!raw || typeof raw !== 'object') throw new ReviseHttpError(400, 'Expected a paint request.');
  const { sessionId, requestId, baseRevision, startTick: start, endTick: end, target, prompt, tensionCurve: drawing, replayVideoKey } = raw as Partial<EditRequest>;
  if (!validId(sessionId) || !validId(requestId) || (baseRevision !== BASE_REVISION && !validId(baseRevision))) {
    throw new ReviseHttpError(400, 'Missing or invalid revision IDs.');
  }
  if (!bounded(start, 0, SCORE_END_TICK) || !bounded(end, 0, Math.min(SCORE_END_TICK, referenceSeconds * TICKS_PER_SECOND))
    || start % GRID_TICKS !== 0 || end % GRID_TICKS !== 0 || start >= end || end - start > MAX_PAINT_TICKS) {
    throw new ReviseHttpError(400, 'Paint a valid range on the musical grid (up to 32 seconds).');
  }
  if (!target || !bounded(target.v, -1, 1) || !bounded(target.a, -1, 1) || !bounded(target.t, 0, 1)) {
    throw new ReviseHttpError(400, 'Invalid mood target.');
  }
  if (prompt !== undefined && (typeof prompt !== 'string' || prompt.length > MAX_PAINT_PROMPT_LENGTH)) {
    throw new ReviseHttpError(400, `Paint prompt must be text up to ${MAX_PAINT_PROMPT_LENGTH} characters.`);
  }
  if (replayVideoKey !== undefined && (typeof replayVideoKey !== 'string' || !/^[0-9a-f]{64}$/.test(replayVideoKey))) {
    throw new ReviseHttpError(400, 'Invalid replay video fingerprint.');
  }
  let tensionCurve: EditRequest['tensionCurve'];
  if (drawing !== undefined) {
    try { tensionCurve = parseTensionCurve(drawing, { startTick: start, endTick: end }); }
    catch (err) { throw new ReviseHttpError(400, (err as Error).message); }
  }
  const direction = prompt?.trim();
  return { sessionId, requestId, baseRevision, startTick: start, endTick: end,
    target: { v: target.v, a: target.a, t: tensionCurve?.[0].t ?? target.t }, ...(direction ? { prompt: direction } : {}),
    ...(tensionCurve ? { tensionCurve } : {}), ...(replayVideoKey ? { replayVideoKey } : {}) };
}

async function body(req: IncomingMessage, maxBytes: number, capture?: (raw: string) => void): Promise<unknown> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new ReviseHttpError(415, 'Expected application/json.');
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) { req.resume(); throw new ReviseHttpError(413, 'Revision request too large.'); }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  capture?.(raw);
  try { return JSON.parse(raw); }
  catch { throw new ReviseHttpError(400, 'Invalid JSON request.'); }
}

/** One local demo clip: once seeded, another clip can't displace it. */
async function demoVideoPreview(req: IncomingMessage, res: ServerResponse, directory: string, key: string) {
  const file = join(directory, 'demo-video-preview-v1.json');
  const saved = await readFile(file, 'utf8').catch(err => { if (err.code !== 'ENOENT') throw err; });
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    if (!saved) { res.writeHead(404).end(); return; }
    const entry = JSON.parse(saved) as { key: string; preview: FramePreview };
    if (entry.key !== key) { res.writeHead(409).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(entry.preview));
    return;
  }
  if (req.method !== 'PUT') { res.writeHead(405, { Allow: 'GET, PUT' }).end(); return; }
  if (saved) { req.resume(); res.writeHead(204).end(); return; }
  const { thumbs, cuts } = (await body(req, 2 * 1024 * 1024) ?? {}) as Partial<FramePreview>;
  const time = (value: unknown) => bounded(value, 0, Number.MAX_VALUE);
  if (!Array.isArray(thumbs) || !thumbs.length || thumbs.length > 48 || thumbs.some(thumb => !thumb || !time(thumb.t)
    || typeof thumb.url !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(thumb.url))
    || !Array.isArray(cuts) || cuts.length > 600 || cuts.some(cut => !time(cut))) {
    throw new ReviseHttpError(400, 'Invalid video frame preview.');
  }
  await mkdir(directory, { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ key, preview: { thumbs: thumbs.map(({ t, url }) => ({ t, url })), cuts } }), { mode: 0o600 });
    await link(temporary, file); // Publish atomically without overwriting an earlier seed.
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  } finally { await rm(temporary, { force: true }); }
  res.writeHead(204).end();
}

export function byteRange(range: string, size: number): [start: number, end: number] | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && start <= end && start < size ? [start, end] : null;
}

async function sendWav(req: IncomingMessage, res: ServerResponse, file: string) {
  const { size } = await stat(file);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', 'audio/wav');
  res.setHeader('Cache-Control', 'no-cache');
  let start = 0, end = size - 1;
  if (req.headers.range) {
    const range = byteRange(req.headers.range, size);
    if (!range) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    [start, end] = range;
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  res.setHeader('Content-Length', end - start + 1);
  if (req.method === 'HEAD') { res.end(); return; }
  await pipeline(createReadStream(file, { start, end }), res).catch((err) => {
    if (!res.destroyed) throw err;
  });
}

async function sendTranscript(res: ServerResponse,
  stream: (signal: AbortSignal, send: (frame: TranscriptFrame) => Promise<void>) => Promise<void>) {
  const closed = new AbortController();
  res.once('close', () => closed.abort());
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  res.write('retry: 1500\n\n');
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableNeedDrain) res.write(': keepalive\n\n');
  }, 15_000);
  try {
    await stream(closed.signal, async frame => {
      if (closed.signal.aborted || res.writableEnded) return;
      if (!res.write(`data: ${JSON.stringify(frame)}\n\n`)) await once(res, 'drain', { signal: closed.signal });
    });
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
}

export function reviseApi(env: Record<string, string>, root = process.cwd()): Plugin {
  const audit = new ReviseAudit(join(root, '.revise', 'revise.log'));
  const baseline = join(root, '.revise', 'baseline');
  const baselineFiles = { midi: join(baseline, 'score.mid'), wav: join(baseline, 'score.wav') };
  const fixtures = join(root, 'scripts', 'revise', 'fixtures');
  const baselineSource = join(fixtures, 'phraseslices_score.txt');
  const demoAudio = join(fixtures, 'demo-audio');
  const python = join(root, '.revise', 'venv', 'bin', 'python');
  const pyEnv = { ...process.env, PYTHONPATH: join(root, 'text-to-midi', 'src'), PYTHONDONTWRITEBYTECODE: '1' };
  const renderer = join(root, '.revise', 'renderer', 'render-take.mjs');
  const llm = { key: env.LLM_API_KEY, model: env.LLM_MODEL, baseUrl: env.LLM_BASE_URL || 'https://openrouter.ai/api/v1' };
  const jointMood = env.REVISE_MOOD_MODE !== 'assessed';
  const durable = jointMood && (env.REVISE_BACKEND || 'durable') === 'durable';
  const phraseAware = jointMood && env.REVISE_PHRASE_CONTEXT !== 'off';
  const phraseSources = ['composition_phrases_with_semantic_content.txt', 'composition_phrases.txt'];
  const analysisLlm = { ...llm, model: env.LLM_ANALYSIS_MODEL || 'openrouter/google/gemini-4-hydrogen' };
  const setup = 'Run npm run prepare:revise to prepare the baseline score and renderer.';
  let score: Promise<{ text: string; reference: MoodTrajectory }> | undefined;
  const baselineScore = () => score ??= readFile(baselineSource, 'utf8')
    .then(text => ({ text, reference: parsePhraseSliceTrajectory(text) }))
    .catch(error => { throw new ReviseHttpError(503, `Could not load the bundled PhraseSlice score: ${(error as Error).message}`); });
  const reference = async () => (await baselineScore()).reference;

  const run: RunEdit = async (intent, parent, signal, progress, staged) => {
    const { startTick, endTick, sessionId, requestId, baseRevision } = intent;
    const ids = { sessionId, requestId, baseRevision };
    const log = (event: string, data: object) => audit.append(event, { ...ids, ...data });
    await log(staged ? 'analysis.retry' : 'edit.start', { intent, parentMidi: parent.midi });
    const directory = staged?.directory ?? await mkdtemp(join(tmpdir(), 'arc-revise-take-'));
    const midi = staged?.midi ?? join(directory, 'score.mid'), wav = staged?.wav ?? join(directory, 'score.wav');
    const patchPath = join(directory, 'patch.json');
    const command = async (stage: string, executable: string, args: string[], timeout: number, attempt?: number) => {
      await log('worker.start', { stage, attempt, executable, args, timeout });
      const at = performance.now();
      try {
        const result = await exec(executable, args, { cwd: root, env: pyEnv, signal, timeout });
        await log('worker.result', { stage, attempt, exitCode: 0, elapsedMs: Math.round(performance.now() - at), ...result });
        return result;
      } catch (err) {
        await log('worker.result', { stage, attempt, elapsedMs: Math.round(performance.now() - at), error: errorDetails(err) });
        throw err;
      }
    };
    const py = (script: string, args: string[], attempt?: number) => command(script, python,
      [join(root, 'scripts', 'revise', script), ...args], 15_000, attempt);
    let modelMs = 0, validationMs = 0, renderMs = 0, analysisMs = 0;
    const prior = parent.assessments ?? [];
    const saveTake = async (assessment: RevisionMoodSpan, phrases?: PhraseSpan[]) => {
      signal.throwIfAborted();
      const assessments = [...prior, assessment];
      const phraseMap = phrases && join(directory, 'phrases.json');
      if (phraseMap) await writeFile(phraseMap, JSON.stringify(phrases));
      await log(assessment.source === 'predicted' ? 'edit.predicted' : 'edit.assessed', { assessment });
      signal.throwIfAborted();
      return { directory, midi, wav, assessments, phraseMap };
    };
    const reviseAndRender = async () => {
      const phraseArgs = !phraseAware ? [] : parent.phraseMap ? ['--phrase-map', parent.phraseMap]
        : baseRevision === BASE_REVISION ? phraseSources.flatMap((file) => ['--phrase-source', join(root, file)]) : [];
      const { stdout } = await py('inspect_score.py', [parent.midi, String(startTick), String(endTick), ...phraseArgs]).catch(() => {
        throw new Error('Could not read the current MIDI passage. Check the revision setup.');
      });
      const { phraseMap, phraseContext, phraseWarning, ...score } = JSON.parse(stdout) as ScoreContext & {
        phraseMap?: PhraseSpan[]; phraseContext?: PhraseBlock[]; phraseWarning?: string;
      };
      const ref = await reference();
      const from = Math.max(0, startTick / TICKS_PER_SECOND - 4);
      const to = Math.min(ref.duration_seconds, endTick / TICKS_PER_SECOND + 4);
      const cues = ref.keyframes.filter((k) => k.time_seconds >= from && k.time_seconds <= to);
      if (phraseContext) score.phrases = phrasePrompt(phraseContext, intent, ref, prior);
      if (phraseAware) await log('edit.phrase_context', { blocks: phraseContext?.length ?? 0, warning: phraseWarning });
      const joint = jointMood ? { parentMood: score.phrases ? undefined : surroundingMood(ref, prior, from, to) } : undefined;
      let repair: string | undefined;
      let prediction: RevisionMoodSpan | undefined;
      let phrases: PhraseSpan[] | undefined;
      for (let attempt = 1; attempt <= 2; ++attempt) {
        signal.throwIfAborted();
        try {
          const started = performance.now();
          const proposal = await proposeEdit(llm, intent, score, cues, signal,
            (event, data) => log(event, { attempt, ...data }), repair, joint).finally(() => { modelMs += performance.now() - started; });
          const patch = { startTick, endTick, tracks: proposal.tracks, phraseLengths: proposal.phraseLengths };
          await log('edit.proposed_patch', { attempt, patch, prediction: proposal.prediction });
          await writeFile(patchPath, JSON.stringify(patch));
          const validating = performance.now();
          try {
            await py('splice.py', ['--require-change', parent.midi, patchPath, midi], attempt);
          } catch (err) {
            const failure = err as { code?: number; stderr?: string };
            if (failure.code === 2) throw new InvalidPatch((failure.stderr ?? 'Invalid score patch.').trim().slice(0, 500));
            throw new Error('Could not apply the patch. Check the revision tools.');
          } finally { validationMs += performance.now() - validating; }
          prediction = proposal.prediction;
          if (phraseAware && proposal.phraseLengths) {
            phrases = splicePhraseMap(phraseMap ?? [], intent, proposal.phraseLengths);
          }
          repair = undefined;
          break;
        } catch (err) {
          if (!(err instanceof InvalidPatch)) throw err;
          repair = err.message;
          await log('edit.rejected_patch', { attempt, reason: repair, expectedTicks: endTick - startTick });
        }
      }
      if (repair) throw new Error(`The agent could not fit a valid edit: ${repair}`);
      signal.throwIfAborted();
      progress('rendering');
      const renderingAt = performance.now();
      try {
        await command('render', process.execPath, [renderer, midi, wav], 90_000);
        const { size } = await stat(wav);
        if (size <= 44) throw new Error('No audio frames');
        await log('edit.rendered', { midi, wav, wavBytes: size });
      } catch {
        throw new Error('The revised score could not be rendered. The current take has not changed.');
      } finally { renderMs = performance.now() - renderingAt; }
      return { prediction, phrases };
    };
    const bounds = { startTick, endTick };
    try {
      if (!staged) {
        const { prediction, phrases } = await reviseAndRender();
        if (prediction) return await saveTake(prediction, phrases);
      }
      signal.throwIfAborted();
      progress('analyzing');
      const analyzingAt = performance.now();
      try {
        const start = startTick / TICKS_PER_SECOND, end = endTick / TICKS_PER_SECOND;
        const audioOrigin = Math.max(0, start - CONTEXT_SECONDS);
        const audioEnd = Math.min(SCORE_END_TICK / TICKS_PER_SECOND, end + CONTEXT_SECONDS);
        const excerpt = join(directory, 'analysis.wav');
        const { stdout } = await py('inspect_score.py', [midi, String(startTick), String(endTick), String(CONTEXT_SECONDS * TICKS_PER_SECOND)]);
        await command('analysis.excerpt', 'ffmpeg', ['-v', 'error', '-nostdin', '-y', '-ss', String(audioOrigin), '-i', wav,
          '-t', String(audioEnd - audioOrigin), '-ar', '24000', '-c:a', 'pcm_s16le', excerpt], 15_000);
        const ref = await reference();
        const assessment = await analyzeTake(analysisLlm, bounds, JSON.parse(stdout), await readFile(excerpt), {
          audioOrigin, audioEnd,
          before: surroundingMood(ref, prior, audioOrigin, start),
          after: surroundingMood(ref, prior, end, Math.min(audioEnd, ref.duration_seconds)),
        }, signal, (event, data) => log(event, { stage: 'analysis', ...data }));
        return await saveTake(assessment);
      } catch (err) {
        signal.throwIfAborted();
        await log('analysis.failed', { error: errorDetails(err) });
        const detail = err instanceof Error ? err.message : 'Unknown error.';
        throw new AssessmentFailed({ directory, midi, wav }, `Mood analysis failed. The current take is unchanged. ${detail.slice(0, 240)}`);
      } finally { analysisMs += performance.now() - analyzingAt; }
    } catch (err) {
      if (!(err instanceof AssessmentFailed)) await rm(directory, { recursive: true, force: true });
      audit.record(signal.aborted ? 'edit.aborted' : 'edit.failed', { ...ids, error: errorDetails(err) });
      if (err instanceof Error && ['AbortError', 'TimeoutError'].includes(err.name) && !signal.aborted) {
        throw new Error('The revision model timed out. Try again or paint a shorter range.');
      }
      throw err;
    } finally {
      const timing = { modelMs: Math.round(modelMs), validationMs: Math.round(validationMs), renderMs: Math.round(renderMs), analysisMs: Math.round(analysisMs) };
      audit.record('edit.timings', { ...ids, ...timing });
      console.info(`[revise ${requestId}] model ${timing.modelMs}ms · validate ${timing.validationMs}ms · render ${timing.renderMs}ms · analyze ${timing.analysisMs}ms`);
    }
  };

  let closeBackend: (() => Promise<void>) | undefined;
  return {
    name: 'revise-api',
    closeBundle: () => closeBackend?.(),
    configureServer(server) {
      // Keep the legacy path independent of SQLite and the PhraseSlice seed unless the flag is on.
      const openJobs = async () => {
        if (!durable) return new ReviseJobs(baselineFiles, run);
        const [{ DurableReviseJobs, gatewayModels }, { validateSeed }, { wavRenderer }] = await Promise.all([
          import('./durable/reviseDurable'), import('./durable/phraseDraft'), import('./durable/renderScore'),
        ]);
        const [{ text: seed }, midi] = await Promise.all([baselineScore(), readFile(join(root, 'composition.mid'))]);
        validateSeed(seed, midi);
        return DurableReviseJobs.open({ directory: join(root, '.revise', 'durable-v2'), seed, ...gatewayModels(llm),
          render: wavRenderer(renderer, root), demoAudio,
          log: (event, data) => audit.record(event, data) });
      };
      const opened = openJobs().catch(err => {
        audit.record('server.backend_error', { backend: durable ? 'durable' : 'legacy', error: errorDetails(err) });
        return null;
      });
      let closing: Promise<void> | undefined;
      closeBackend = () => closing ??= opened.then(async jobs => { await jobs?.close(); });
      const getJobs = async () => {
        const jobs = closing ? null : await opened;
        if (!jobs) throw new ReviseHttpError(503, 'Could not start the revision backend. Check .revise/revise.log and restart the dev server.');
        return jobs;
      };
      audit.record('server.start', { model: llm.model, backend: durable ? 'durable' : 'legacy', moodMode: jointMood ? 'predicted' : 'assessed',
        analysisModel: jointMood ? undefined : analysisLlm.model, configured: Boolean(llm.key && llm.model) });
      server.httpServer?.once('close', () => {
        audit.record('server.close');
        void closeBackend?.().catch(console.error);
      });
      server.middlewares.use(REVISE_API, async (req, res) => {
        const startedAt = new Date().toISOString();
        const started = performance.now();
        const method = req.method;
        const url = (req.url ?? '/').split('?')[0];
        const clientId = validId(req.headers['x-arc-client']) ? req.headers['x-arc-client'] : undefined;
        let requestBody: string | undefined;
        let responseBody: unknown;
        let logged = false;
        const recordHttp = (aborted: boolean) => {
          if (logged) return;
          logged = true;
          audit.record('http', { startedAt, clientId, method, path: REVISE_API + url, range: req.headers.range,
            requestBody, responseBody, status: res.headersSent ? res.statusCode : null, aborted,
            contentRange: res.getHeader('Content-Range'), contentLength: res.getHeader('Content-Length'),
            elapsedMs: Math.round(performance.now() - started) });
        };
        res.once('finish', () => recordHttp(false));
        res.once('close', () => recordHttp(!res.writableFinished));
        const json = (status: number, value: unknown) => {
          responseBody = value;
          res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
        };
        try {
          if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) {
            throw new ReviseHttpError(403, 'Revision requests must come from this editor.');
          }
          const requestUrl = new URL(req.url ?? '/', 'http://local');
          const path = requestUrl.pathname.split('/').filter(Boolean);
          const [resource, a, b] = path;
          if (resource === 'demo-video-preview' && path.length === 2 && /^[0-9a-f]{64}$/.test(a)) {
            await demoVideoPreview(req, res, join(root, '.revise'), a);
            return;
          }
          if (method === 'POST' && resource === 'events' && path.length === 1) {
            const batch = await body(req, 64 * 1024) as { clientId?: unknown; actions?: unknown } | null;
            if (!validId(batch?.clientId) || !Array.isArray(batch.actions) || !batch.actions.length || batch.actions.length > 100
              || batch.actions.some((action) => !action || typeof action.kind !== 'string' || !Number.isSafeInteger(action.seq))) {
              throw new ReviseHttpError(400, 'Invalid browser audit batch.');
            }
            await audit.append('ui.actions', { clientId: batch.clientId, actions: batch.actions });
            return json(200, { recorded: batch.actions.length });
          }
          if (method === 'POST' && resource === 'jobs' && path.length === 1) {
            const raw = await body(req, 4096, (data) => { requestBody = data; });
            const intent = validateIntent(raw, (await reference()).duration_seconds);
            if (intent.replayVideoKey && !durable) throw new ReviseHttpError(409, 'Replay requires Durable Revise.');
            const replayTake = intent.replayVideoKey ? (await import('./durable/demoReplay')).replayTakeForIntent(intent) : undefined;
            if (!replayTake) {
              if (!llm.key || !llm.model) throw new ReviseHttpError(503, 'Set LLM_API_KEY and LLM_MODEL in .env and restart the dev server.');
              try { checkModel(llm.model); if (!jointMood) checkModel(analysisLlm.model); }
              catch (err) { throw new ReviseHttpError(503, (err as Error).message); }
              await Promise.all([access(renderer), access(baselineFiles.midi)]).catch(() => {
                throw new ReviseHttpError(503, setup);
              });
              if (!durable) await access(python).catch(() => {
                throw new ReviseHttpError(503, 'Legacy Revise requires separate Python worker setup. Unset REVISE_BACKEND and REVISE_MOOD_MODE to use Durable Revise.');
              });
            }
            if (intent.tensionCurve && !durable) throw new ReviseHttpError(409, 'Drawing a tension curve requires Durable Revise.');
            await audit.append('edit.submitted', { clientId, ...intent }).catch(() => {
              throw new ReviseHttpError(503, 'Could not write the revision audit log. Check .revise/revise.log permissions.');
            });
            return json(202, await (await getJobs()).submit(intent));
          }
          if (resource === 'jobs' && path.length === 4 && path[3] === 'retry-analysis' && method === 'POST' && validId(a) && validId(b)) {
            return json(202, await (await getJobs()).retryAnalysis(a, b));
          }
          if (resource === 'jobs' && path.length === 3 && validId(a) && validId(b)) {
            if (method === 'GET') return json(200, await (await getJobs()).status(a, b));
            if (method === 'DELETE') {
              const jobs = await getJobs();
              await jobs.cancel(a, b, durable && requestUrl.searchParams.get('replay') === 'true');
              res.writeHead(204).end();
              return;
            }
          }
          if (resource === 'sessions' && path.length === 3 && validId(a) && b === 'transcript' && method === 'GET') {
            const jobs = durable ? await getJobs() : undefined;
            await sendTranscript(res, (signal, send) => jobs && 'streamTranscript' in jobs
              ? jobs.streamTranscript(a, signal, send) : send({ entries: [], unavailable: true }));
            return;
          }
          if (resource === 'sessions' && path.length === 2 && validId(a) && method === 'DELETE') {
            await (await getJobs()).closeSession(a);
            res.writeHead(204).end();
            return;
          }
          if (resource === 'baseline' && path.length === 2) {
            if (a === 'score.phraseslice' && method === 'GET') {
              if (requestUrl.searchParams.get('replay') === 'true') {
                if (!durable) throw new ReviseHttpError(409, 'Replay requires Durable Revise.');
                const jobs = await getJobs();
                if (!('requireReplay' in jobs)) throw new ReviseHttpError(409, 'Replay requires Durable Revise.');
                await Promise.all([jobs.requireReplay('mood'), jobs.requireReplay('tension'), jobs.requireReplay('addendum')]);
                res.setHeader(REPLAY_HEADER, '1');
              }
              const { text } = await baselineScore();
              if (durable) res.setHeader(TENSION_CURVE_HEADER, '1');
              res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(text);
              return;
            }
            if (a === 'score.wav' && (method === 'GET' || method === 'HEAD')) {
              const replay = requestUrl.searchParams.get('replay') === 'true';
              const wav = replay ? join(demoAudio, 'original.wav') : baselineFiles.wav;
              await access(wav).catch(() => { throw new ReviseHttpError(503, replay ? 'The bundled original demo WAV is missing.' : setup); });
              return await sendWav(req, res, wav);
            }
          }
          if (resource === 'takes' && path.length === 3 && validId(a) && b.endsWith('.wav') && (method === 'GET' || method === 'HEAD')) {
            const rev = b.slice(0, -4);
            const files = validId(rev) ? await (await getJobs()).take(a, rev) : undefined;
            if (files) return await sendWav(req, res, files.wav);
          }
          json(404, { error: 'Revision resource not found.' });
        } catch (err) {
          if (res.destroyed || res.headersSent) return;
          if (err instanceof ReviseHttpError) return json(err.status, { error: err.message });
          audit.record('http.error', { method, path: REVISE_API + url, clientId, error: errorDetails(err) });
          console.warn('[revise]', err);
          json(500, { error: 'Revision service unavailable.' });
        }
      });
    },
  };
}
