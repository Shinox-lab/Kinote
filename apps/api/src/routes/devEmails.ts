import type { FastifyPluginAsync } from 'fastify';
import { EMAIL_SAMPLES, renderEmail, type EmailBrand } from '@kinote/shared';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Development only: every email with sample data. GET /dev/emails lists them; GET /dev/emails/:id shows one
 * as html, or as its plain-text part with ?format=text. buildApiServer registers this only with `devEmails`,
 * which main.ts sets when NODE_ENV isn't production.
 */
export const devEmailRoutes: FastifyPluginAsync<{ brand: EmailBrand }> = async (app, { brand }) => {
  app.get('/dev/emails', { config: { auth: 'public' } }, async (_req, reply) => {
    const items = Object.keys(EMAIL_SAMPLES)
      .map((id) => `<li><a href="/dev/emails/${id}">${escape(id)}</a> · <a href="/dev/emails/${id}?format=text">text</a></li>`)
      .join('');
    return reply.type('text/html; charset=utf-8').send(`<!DOCTYPE html><title>Kinote emails</title><h1>Kinote emails</h1><ul>${items}</ul>`);
  });

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>(
    '/dev/emails/:id',
    { config: { auth: 'public' } },
    async (req, reply) => {
      const content = Object.hasOwn(EMAIL_SAMPLES, req.params.id) ? EMAIL_SAMPLES[req.params.id] : undefined;
      if (!content) return reply.status(404).send({ error: 'not_found' });
      const { subject, text, html } = renderEmail(content, brand);
      if (req.query.format === 'text') return reply.type('text/plain; charset=utf-8').send(`Subject: ${subject}\n\n${text}`);
      return reply.type('text/html; charset=utf-8').send(html);
    }
  );
};
