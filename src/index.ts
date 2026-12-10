import 'dotenv/config';
import { DeepSeekRuleCompiler } from './compiler/deepseek.js';
import { buildServer } from './server.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';
const apiKey = process.env.DEEPSEEK_API_KEY ?? '';
const baseUrl = process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com';
const model = process.env.DEEPSEEK_MODEL ?? 'deepseek-chat';
const timeoutMs = Number(process.env.COMPILER_TIMEOUT_MS ?? 7200);
const maxConcurrency = Number(process.env.COMPILER_MAX_CONCURRENCY ?? 50);
const sessionTtlMs = Number(process.env.SESSION_TTL_MS ?? 600_000);

const compiler = new DeepSeekRuleCompiler({
  apiKey,
  baseUrl,
  model,
  timeoutMs,
  maxConcurrency,
});

const app = buildServer({
  compiler,
  sessionTtlMs,
  logger: process.env.NODE_ENV !== 'test',
});

async function shutdown(signal: string) {
  app.log.info({ signal }, 'Shutting down Night Watch server...');
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
