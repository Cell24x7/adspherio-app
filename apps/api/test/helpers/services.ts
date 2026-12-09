import net from 'node:net';

/** True when something accepts TCP connections on the URL's host and port (within 1 s). */
export function isReachable(url: string, defaultPort: number): Promise<boolean> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const socket = net.connect({ host: hostname, port: Number(port || defaultPort) });
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * Logs why an integration suite is skipped. In CI the services must be there (ci.yml starts them),
 * so a missing one fails the run instead of silently skipping tests.
 */
export function warnSkipped(service: string, url: string): void {
  if (process.env.CI) {
    throw new Error(`${service} is not reachable at ${url} in CI. Check the services in ci.yml.`);
  }
  // eslint-disable-next-line no-console
  console.warn(
    `\n⚠ ${service} is not reachable at ${url}: skipping its tests. Run \`pnpm infra:up\`.\n`,
  );
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `check` returns a value that is not undefined, or fails after `timeoutMs`. */
export async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await sleep(intervalMs);
  }
}
