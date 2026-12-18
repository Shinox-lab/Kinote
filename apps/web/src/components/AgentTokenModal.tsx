import { useRef, useState } from 'react';
import { encodeConnectionText, type ConnectionSpace } from '../lib/connectionText.js';
import { useFocusTrap } from '../lib/useFocusTrap.js';
import { Button } from './ui.js';

/** The command that connects Claude Code to this workspace's MCP endpoint with the token. */
export function claudeMcpAddCommand(origin: string, token: string): string {
  return `claude mcp add --transport http kinote ${origin}/mcp --header "Authorization: Bearer ${token}"`;
}

/** What the connection text says besides the key and address. */
export interface ConnectionFacts {
  workspace: string;
  spaces: ConnectionSpace[];
  expiresAt: string | null;
}

/**
 * Shows a new agent token once, led by the connection text (address, key, workspace, spaces and expiry in one
 * value). The secret lives only in this component's props, the page's state while it is open, and the clipboard
 * if the person copies it; closing removes it from the page for good.
 */
export function AgentTokenModal({
  agentName,
  token,
  connection,
  onClose,
}: {
  agentName: string;
  token: string;
  connection: ConnectionFacts;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const textField = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<{ what: 'text' | 'key'; ok: boolean } | null>(null);
  useFocusTrap(panel, true, onClose);
  const origin = window.location.origin;
  const command = claudeMcpAddCommand(origin, token);
  const connectionText = encodeConnectionText({ address: `${origin}/mcp`, key: token, ...connection });

  async function copy(what: 'text' | 'key') {
    try {
      await navigator.clipboard.writeText(what === 'text' ? connectionText : token);
      setCopied({ what, ok: true });
    } catch {
      // No clipboard permission: select the text so the person can copy it themselves.
      (what === 'text' ? textField : field).current?.select();
      setCopied({ what, ok: false });
    }
  }
  const status =
    copied === null
      ? ''
      : copied.ok
        ? copied.what === 'text'
          ? 'Connection text copied.'
          : 'Key copied.'
        : `Could not copy automatically. The ${copied.what === 'text' ? 'connection text' : 'key'} is selected: copy it now.`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-token-title"
        tabIndex={-1}
        className="flex max-h-full w-full max-w-2xl flex-col gap-4 overflow-auto rounded-lg border border-line bg-surface p-5 shadow-pop"
      >
        <h2 id="agent-token-title" className="text-lg font-semibold">
          Token for {agentName}
        </h2>
        <p className="rounded-md border border-line bg-hover px-3 py-2 text-sm">This token is shown once. Store it now.</p>
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Connection text</h3>
          <div className="flex gap-2">
            <input
              ref={textField}
              readOnly
              aria-label="Connection text"
              value={connectionText}
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 rounded-md border border-line bg-page px-3 py-2 font-mono text-sm"
            />
            <Button onClick={() => copy('text')}>Copy</Button>
          </div>
          <p className="text-xs text-muted">Paste this into the app you're connecting. It contains the key: treat it like a password.</p>
        </div>
        <p role="status" className="min-h-5 text-sm text-muted">
          {status}
        </p>
        <h3 className="text-sm font-semibold">Or connect by hand</h3>
        <div className="flex gap-2">
          <input
            ref={field}
            readOnly
            aria-label="The new token"
            value={token}
            onFocus={(e) => e.currentTarget.select()}
            className="min-w-0 flex-1 rounded-md border border-line bg-page px-3 py-2 font-mono text-sm"
          />
          <Button variant="secondary" onClick={() => copy('key')}>
            Copy key
          </Button>
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Connect Claude Code</h3>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-line bg-page p-3 text-xs">{command}</pre>
          <p className="text-xs text-muted">Any MCP client works: point it at {window.location.origin}/mcp with this token as a Bearer header.</p>
        </div>
        <div>
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    </div>
  );
}
