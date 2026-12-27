import { useMemo } from 'react';
import { sanitizeHtml } from './sanitize.js';

/** The only place the console sets markup: the string has just been through `sanitizeHtml`. */
export function Html({ html, className, pictures }: { html: string; className?: string; /** Object addresses the viewer made, by name. */ pictures?: ReadonlyMap<string, string> }) {
  const safe = useMemo(() => sanitizeHtml(html, pictures), [html, pictures]);
  // eslint-disable-next-line react/no-danger -- sanitised on the line above
  return <div className={className} dangerouslySetInnerHTML={{ __html: safe }} />;
}
