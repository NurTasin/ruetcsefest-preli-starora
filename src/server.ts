import Fastify, { type FastifyInstance } from 'fastify';
import type { RuleCompiler } from './compiler/types.js';
import { SessionManager } from './session/manager.js';

export interface ServerOptions {
  compiler: RuleCompiler;
  sessionTtlMs?: number;
  logger?: boolean;
}

class MalformedJsonError extends Error {
  constructor() {
    super('Malformed JSON');
    this.name = 'MalformedJsonError';
  }
}

export function buildServer(options: ServerOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 2 * 1024 * 1024,
  });

  const manager = new SessionManager({
    compiler: options.compiler,
    sessionTtlMs: options.sessionTtlMs,
  });

  const parseJsonBody = (
    _req: unknown,
    body: string | Buffer,
    done: (err: Error | null, parsed?: unknown) => void,
  ) => {
    const str = typeof body === 'string' ? body : body.toString('utf8');
    if (str.trim().length === 0) {
      done(new MalformedJsonError());
      return;
    }
    try {
      const parsed: unknown = JSON.parse(str);
      done(null, parsed);
    } catch {
      done(new MalformedJsonError());
    }
  };

  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, parseJsonBody);
  app.addContentTypeParser('*', { parseAs: 'string' }, parseJsonBody);

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof MalformedJsonError || (err as { statusCode?: number }).statusCode === 400) {
      return reply.status(400).send({ error: 'MALFORMED_JSON' });
    }
    app.log.error(err);
    return reply.status(500).send({ error: 'INTERNAL_SERVER_ERROR' });
  });

  app.get('/health', async (_request, reply) => {
    return reply.status(200).send({ status: 'ok' });
  });

  app.post('/decide', async (request, reply) => {
    const result = await manager.handleEvent(request.body);
    return reply.status(result.status).send(result.body);
  });

  app.addHook('onClose', async () => {
    manager.dispose();
  });

  return app;
}
