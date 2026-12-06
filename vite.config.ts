import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { placeMood } from './src/server/placeMood';
import { reviseApi } from './src/server/reviseApi';

/**
 * POST /api/place-mood { text } -> { name, v, a, t, reason }. Dev server only: the LLM key stays in
 * .env on this machine (see .env.example). Without a key it answers 503 and the UI uses its word list.
 */
function moodApi(env: Record<string, string>): Plugin {
  return {
    name: 'mood-api',
    configureServer(server) {
      server.middlewares.use('/api/place-mood', async (req, res) => {
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(body));
        };
        if (req.method !== 'POST') return send(405, { error: 'POST only' });
        if (!env.LLM_API_KEY || !env.LLM_MODEL) return send(503, { error: 'LLM_API_KEY or LLM_MODEL is empty in .env' });
        try {
          let body = '';
          for await (const chunk of req) body += chunk;
          const text = String(JSON.parse(body).text ?? '').slice(0, 80);
          if (!text.trim()) return send(400, { error: 'empty text' });
          const llm = { key: env.LLM_API_KEY, model: env.LLM_MODEL, baseUrl: env.LLM_BASE_URL || 'https://openrouter.ai/api/v1' };
          send(200, await placeMood(text, llm));
        } catch (err) {
          send(502, { error: err instanceof Error ? err.message : 'LLM request failed.' });
        }
      });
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
