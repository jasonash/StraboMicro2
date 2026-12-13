/**
 * A request that never reached the server (computer offline, server down for
 * its nightly backup, connection dropped) is not a fault of the app. Such a
 * failure gets a plain message for the user and stays out of Sentry: the
 * renderer sends every console.error there (src/main.tsx), so it is logged as
 * a warning instead. Any other failure (a server error status, bad JSON)
 * is still an error.
 *
 * Sentry ELECTRON-3K (2026-12-11, sample list) and ELECTRON-37 (2026-11,
 * instrument list): "TypeError: Failed to fetch (strabospot.org)", shown to
 * the user as it was.
 *
 * No app imports: tested in Node (npm run test:network-error).
 */

const COULD_NOT_REACH = 'Could not reach ';

/** "strabospot.org" for "https://www.strabospot.org/..."; "the server" when the address cannot be read. */
export function serverName(serverUrl: string): string {
  try {
    const host = new URL(serverUrl).host.replace(/^www\./, '');
    return host || 'the server';
  } catch {
    return 'the server';
  }
}

export function couldNotReachText(serverUrl: string): string {
  return `${COULD_NOT_REACH}${serverName(serverUrl)}. Check your connection and try again.`;
}

/**
 * True when the request got no answer at all. fetch() rejects with a
 * TypeError then ("Failed to fetch" in Chromium; Sentry adds the host in
 * parentheses), and authenticatedFetch throws couldNotReachText when the
 * token could not be refreshed for the same reason.
 */
export function isNetworkFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.message.startsWith(COULD_NOT_REACH)) return true;
  if (err.name !== 'TypeError') return false;
  return /^(Failed to fetch|Load failed|NetworkError|fetch failed|net::ERR_)/i.test(err.message);
}

/** The line a dialog shows for a failed load. */
export function loadFailureText(err: unknown, serverUrl: string, fallback: string): string {
  if (isNetworkFailure(err)) return couldNotReachText(serverUrl);
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * Logs a failed load: a warning for a network failure (console and app.log,
 * not Sentry), console.error for anything else (app.log and Sentry).
 */
export function logLoadFailure(label: string, err: unknown): void {
  if (!isNetworkFailure(err)) {
    console.error(label, err);
    return;
  }
  console.warn(label, err);
  const text = `${label} ${err instanceof Error ? err.message : String(err)}`;
  if (typeof window !== 'undefined') {
    window.api?.logs?.write('WARN', text, 'network').catch(() => {
      // The log is a convenience; never fail the caller over it
    });
  }
}
