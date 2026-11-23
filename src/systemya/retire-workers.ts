/**
 * Every build mints new folders for STomp's runtime under one root (scripts/prepare-stomp.mjs),
 * so each deploy registers the service worker at a new scope and leaves the last build's
 * registration behind. A tab open across the deploy still runs on that registration, and the
 * edge keeps a build's files for 72 hours (scripts/keep-recent.mjs), so a registration is retired
 * only once its own worker script is gone from the edge, which then answers with the SystemYA
 * shell instead of a script. The fixed folders of builds before minting are retired the same way.
 */

/** The registrations under `root` on `origin` that are not one of this build's `current` scopes. */
export function staleScopes(
  scopes: readonly string[],
  origin: string,
  root: string,
  current: readonly string[],
): string[] {
  const keep = new Set(current.map((path) => `${origin}${path}`));
  return scopes.filter(
    (scope) => scope.startsWith(`${origin}${root}`) && !keep.has(scope),
  );
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Whether the edge no longer serves the worker script at `url`. Unsure (offline, an error) is
 * not gone. */
export async function scriptGone(
  url: string,
  fetcher: Fetcher = fetch,
): Promise<boolean> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "HEAD",
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch {
    return false;
  }
  if (response.status === 404 || response.status === 410) return true;
  if (!response.ok) return false;
  // a missing file gets the app's page (the edge's try_files), not a script
  return !/javascript/i.test(response.headers.get("content-type") ?? "");
}

interface Registrations {
  getRegistrations(): Promise<readonly ServiceWorkerRegistration[]>;
}

/** Unregisters the stale registrations whose build has left the edge; returns their scopes. */
export async function retireStaleWorkers({
  root,
  current,
  origin = location.origin,
  container = navigator.serviceWorker,
  fetcher = fetch,
}: {
  root: string;
  current: readonly string[];
  origin?: string;
  container?: Registrations;
  fetcher?: Fetcher;
}): Promise<string[]> {
  const registrations = await container.getRegistrations();
  const stale = new Set(
    staleScopes(
      registrations.map((registration) => registration.scope),
      origin,
      root,
      current,
    ),
  );
  const retired: string[] = [];
  for (const registration of registrations) {
    if (!stale.has(registration.scope)) continue;
    const worker =
      registration.active ?? registration.waiting ?? registration.installing;
    if (worker && !(await scriptGone(worker.scriptURL, fetcher))) continue;
    if (await registration.unregister()) retired.push(registration.scope);
  }
  return retired;
}

let scheduled = false;

/** Once per page, a while after load so it never competes with the page's own start. */
export function retireStaleWorkersLater(
  root: string,
  current: readonly string[],
): void {
  if (scheduled || !("serviceWorker" in navigator)) return;
  scheduled = true;
  setTimeout(() => {
    retireStaleWorkers({ root, current }).catch(() => {});
  }, 10_000);
}
