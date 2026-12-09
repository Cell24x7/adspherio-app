/**
 * SEC-03: Zod probes for `new Function` to speed up parsing. The web app's CSP forbids eval, so
 * the probe would log a CSP violation on every page; jitless mode skips it (same results).
 */
import { z } from 'zod';

z.config({ jitless: true });
