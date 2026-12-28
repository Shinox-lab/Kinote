import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { HocuspocusProvider, WebSocketStatus } from '@hocuspocus/provider';
import { api } from './api.js';
import { collabDocumentName, collabSocket, collabUrl, connectionState, type ConnectionState } from './collab.js';
import { useWorkspace } from './queries.js';
import { loadSession } from './session.js';

/** A rejected token is fetched again (the old one may have expired) this many times before the editor shows "offline". */
const AUTH_RETRIES = 3;

export interface Live {
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
}

export interface LivePage {
  live: Live | null;
  access: 'read' | 'write';
  state: ConnectionState;
  /** Kinote was updated since this tab was opened: it may read, and must be reloaded to write. */
  outdated: boolean;
  /** Something typed here has not reached the server, or was refused by it. */
  unsaved: boolean;
  error: unknown;
  retry: () => void;
  reconnect: () => void;
}

interface Connection {
  pageId: string;
  live: Live | null;
  access: 'read' | 'write';
  state: ConnectionState;
  outdated: boolean;
  unsaved: boolean;
  error: unknown;
}

/**
 * The page's live connection: fetches a collab token, opens one Hocuspocus
 * provider and shares it with the editor and the presence strip. The provider
 * asks for a fresh token on every (re)connect, a refused token is fetched again
 * a few times, and the provider/doc are destroyed on unmount or page change.
 * The awareness carries the person's id and name (BlockNote already carries
 * their name and colour for the cursors).
 *
 * The connection is tied to its page id: until the new page's provider exists
 * the hook returns no live document, so a navigation can never paint or edit
 * the previous page under the new page's title.
 */
export function useLivePage(pageId: string, onSynced: () => void): LivePage {
  const { tenant } = useWorkspace();
  const [conn, setConn] = useState<Connection>({
    pageId,
    live: null,
    access: 'read',
    state: 'connecting',
    outdated: false,
    unsaved: false,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  const reconnect = useRef<() => void>(() => {});
  // Always the latest callback, without restarting the connection when it changes.
  const synced = useRef(onSynced);
  useEffect(() => {
    synced.current = onSynced;
  });

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let provider: HocuspocusProvider | undefined;
    const ydoc = new Y.Doc();
    setConn({ pageId, live: null, access: 'read', state: 'connecting', outdated: false, unsaved: false, error: null });

    const socket = collabSocket(collabUrl(window.location, import.meta.env.VITE_COLLAB_URL));
    const status: { socket: 'connecting' | 'connected' | 'disconnected'; synced: boolean; authFailed: boolean } = {
      socket: socket.status === WebSocketStatus.Connected ? 'connected' : 'connecting',
      synced: false,
      authFailed: false,
    };
    let failures = 0;
    let mayWrite = false;
    const publish = () =>
      setConn((c) => (c.pageId === pageId ? { ...c, state: connectionState(status) } : c));

    // The first token and the socket handshake start together; the provider
    // sends the token as soon as the socket is open. Every later connect
    // fetches its own token.
    let pending: ReturnType<typeof api.collabToken> | null = api.collabToken(pageId);
    pending.catch((err) => {
      if (!cancelled) setConn((c) => (c.pageId === pageId ? { ...c, error: err } : c));
    });

    const p = new HocuspocusProvider({
      websocketProvider: socket,
      name: collabDocumentName(tenant.id, pageId),
      document: ydoc,
      token: async () => {
        const first = pending;
        pending = null;
        const fresh = await (first ?? api.collabToken(pageId));
        // A token that arrives after the page closed must not authenticate it again.
        if (cancelled) throw new Error('page closed');
        mayWrite = fresh.access === 'write';
        setConn((c) =>
          c.pageId === pageId ? { ...c, access: fresh.access, outdated: fresh.outdated, live: c.live ?? { ydoc, provider: p } } : c
        );
        return fresh.token;
      },
      onStatus: ({ status: s }) => {
        status.socket = s === WebSocketStatus.Connected ? 'connected' : s === WebSocketStatus.Connecting ? 'connecting' : 'disconnected';
        if (status.socket !== 'connected') status.synced = false;
        publish();
      },
      onAuthenticated: () => {
        failures = 0;
        status.authFailed = false;
        setConn((c) => (c.pageId === pageId ? { ...c, error: null } : c));
        publish();
      },
      onAuthenticationFailed: () => {
        failures += 1;
        if (failures > AUTH_RETRIES) {
          status.authFailed = true;
          publish();
          return;
        }
        // Reconnecting asks the token function for a new token.
        socket.disconnect();
        timer = setTimeout(() => void socket.connect(), 1000 * failures);
      },
      onSynced: () => {
        status.synced = true;
        publish();
        synced.current();
      },
    });
    // The provider's own count also counts its questions to the server, so what was typed is kept apart from it.
    // What the editor does by itself for someone who only reads is no change of theirs.
    let unsaved = false;
    const setUnsaved = (value: boolean) => {
      if (unsaved === value) return;
      unsaved = value;
      setConn((c) => (c.pageId === pageId ? { ...c, unsaved } : c));
    };
    ydoc.on('update', (_: Uint8Array, origin: unknown) => {
      if (origin !== p && mayWrite) setUnsaved(true);
    });
    p.on('unsyncedChanges', ({ number }: { number: number }) => {
      if (number === 0) setUnsaved(false);
    });
    p.attach();
    provider = p;
    const user = loadSession()?.user;
    if (user) p.awareness?.setLocalStateField('lwUser', { id: user.id, name: user.name });
    reconnect.current = () => {
      failures = 0;
      status.authFailed = false;
      publish();
      socket.disconnect();
      void socket.connect();
    };

    return () => {
      cancelled = true;
      clearTimeout(timer);
      provider?.destroy();
      ydoc.destroy();
      setConn((c) => (c.pageId === pageId ? { ...c, live: null } : c));
    };
  }, [pageId, tenant.id, attempt]);

  const current = conn.pageId === pageId ? conn : null;
  return {
    live: current?.live ?? null,
    access: current?.access ?? 'read',
    state: current?.state ?? 'connecting',
    outdated: current?.outdated ?? false,
    unsaved: current?.unsaved ?? false,
    error: current?.error ?? null,
    retry: () => {
      setAttempt((n) => n + 1);
    },
    reconnect: () => reconnect.current(),
  };
}
