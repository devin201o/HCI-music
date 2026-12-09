import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import type { Connect, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { checkFrame, describeFrame, MAX_FRAME_BYTES } from './src/server/describeFrame';
import { placeMood } from './src/server/placeMood';
import { reviseApi } from './src/server/reviseApi';

/**
 * POST /api/place-mood { text } -> { name, v, a, t, reason }
 * POST /api/describe-frame { image: data URL } -> { description }
 * Dev server only: the LLM key stays in .env on this machine (see .env.example). Without a key both
 * answer 503; Place mood then falls back to its word list.
 */
function moodApi(env: Record<string, string>): Plugin {
  const llm = (model = env.LLM_MODEL) => ({ key: env.LLM_API_KEY, model, baseUrl: env.LLM_BASE_URL || 'https://openrouter.ai/api/v1' });
  const route = (handle: (body: Record<string, unknown>) => Promise<unknown>, maxBytes = 64 * 1024): Connect.NextHandleFunction =>
    async (req, res) => {
      const send = (status: number, body: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (req.method !== 'POST') return send(405, { error: 'POST only' });
      if (!env.LLM_API_KEY || !env.LLM_MODEL) return send(503, { error: 'LLM_API_KEY or LLM_MODEL is empty in .env' });
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > maxBytes) return send(413, { error: 'Request too large.' });
      }
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(body); }
      catch { return send(400, { error: 'Invalid JSON.' }); }
      try {
        send(200, await handle(parsed));
      } catch (err) {
        send(err instanceof RangeError ? 400 : 502, { error: err instanceof Error ? err.message : 'LLM request failed.' });
      }
    };
  return {
    name: 'mood-api',
    configureServer(server) {
      server.middlewares.use('/api/place-mood', route(async (body) => {
        const text = String(body.text ?? '').slice(0, 80);
        if (!text.trim()) throw new RangeError('empty text');
        return placeMood(text, llm());
      }));
      server.middlewares.use('/api/describe-frame', route(async (body) => {
        let image: string;
        try { image = checkFrame(body.image); }
        catch (err) { throw new RangeError((err as Error).message); }
        return { description: await describeFrame(image, llm(env.LLM_VISION_MODEL || env.LLM_MODEL)) };
      }, MAX_FRAME_BYTES + 1024));
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react(), moodApi(env), reviseApi(env)],
    server: {
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.revise/**'] },
      watch: { ignored: ['**/.revise/**'] },
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});
