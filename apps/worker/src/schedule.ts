type Log = { error: (obj: object, msg: string) => void };

/**
 * Runs `run` at once and then `intervalMs` after each run ends, so two sweeps never overlap in one process
 * (several worker processes may each sweep: `run` must be safe for that). Resolves when `signal` aborts and the
 * run in progress, if any, has finished. A failing run is logged as `failed` and the schedule carries on.
 */
export async function scheduleSweep(o: {
  intervalMs: number;
  signal: AbortSignal;
  run: () => Promise<unknown>;
  log: Log;
  failed: string;
}): Promise<void> {
  while (!o.signal.aborted) {
    try {
      await o.run();
    } catch (err) {
      o.log.error({ err }, o.failed);
    }
    if (o.signal.aborted) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, o.intervalMs);
      o.signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
    });
  }
}
