import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { AppError, ERROR_SENTENCES } from '@kinote/contracts';
import { mapDbError } from '@kinote/db';

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      const details = { ...err.details };
      // Where to pay or upgrade is not for someone a partner let in.
      if (req.actor?.partnerPerson) for (const link of ['billingUrl', 'manageUrl'] as const) delete details[link];
      return reply.status(err.statusCode).send({ ...details, error: err.code, message: err.message });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: 'validation_failed',
        message: ERROR_SENTENCES.validation_failed,
        issues: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    const mapped = mapDbError(err);
    if (mapped) {
      return reply.status(mapped.statusCode).send({ error: mapped.code, message: mapped.message });
    }
    const status = (err as { statusCode?: unknown }).statusCode;
    if (typeof status === 'number' && status >= 400 && status <= 499) {
      // Fastify-native client errors (malformed JSON, 413, 415, ...): keep the status, hide the cause text.
      return reply.status(status).send({
        error: 'validation_failed',
        message: ERROR_SENTENCES.validation_failed,
      });
    }
    // Logged with a fixed message: pino would otherwise copy err.message (a
    // query error's params line included) into msg. See logger.ts.
    req.log.error({ err }, 'unexpected error');
    return reply.status(500).send({
      error: 'internal_error',
      message: ERROR_SENTENCES.internal_error,
    });
  });
}
