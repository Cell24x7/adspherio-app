import { ALL_ROLES, authOf, authorize } from '@/middleware/auth';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { ok } from '@/lib/http';
import { LIMITS, rateLimit } from '@/lib/rateLimit';
import { valid, validate } from '@/middleware/validate';

import * as geo from './geo.service';

const h = (fn: RequestHandler) => fn;
const q = z.string().trim().min(1).max(60);
const country = z.string().regex(/^[A-Z]{2}$/);

const countrySchemas = { query: z.strictObject({ q: q.optional() }) };
const stateSchemas = { query: z.strictObject({ country: country.default('IN'), q: q.optional() }) };
const citySchemas = {
  query: z.strictObject({
    q,
    country: country.optional(),
    state: z
      .string()
      .regex(/^[A-Z0-9]{1,10}$/)
      .optional(),
  }),
};
const pincodeSchemas = { query: z.strictObject({ q }) };
const checkSchemas = {
  body: z.strictObject({
    pincodes: z
      .array(z.string().regex(/^\d{6}$/, 'Pincodes have 6 digits'))
      .min(1)
      .max(1_000),
  }),
};

/** /api/v1/geo (GEO-01): location search for signed-in users. */
export const geoRouter: Router = Router();
geoRouter.use(authorize({ roles: ALL_ROLES }));
geoRouter.use(rateLimit(LIMITS.geoSearchPerUser, (req) => authOf(req).userId));
geoRouter.get(
  '/countries',
  validate(countrySchemas),
  h(async (req, res) => ok(res, await geo.searchCountries(valid(req, countrySchemas).query.q))),
);
geoRouter.get(
  '/states',
  validate(stateSchemas),
  h(async (req, res) => {
    const { query } = valid(req, stateSchemas);
    ok(res, await geo.searchStates(query.country, query.q));
  }),
);
geoRouter.get(
  '/cities',
  validate(citySchemas),
  h(async (req, res) => ok(res, await geo.searchCities(valid(req, citySchemas).query))),
);
geoRouter.get(
  '/pincodes',
  validate(pincodeSchemas),
  h(async (req, res) => ok(res, await geo.searchPincodes(valid(req, pincodeSchemas).query.q))),
);
geoRouter.post(
  '/pincodes/check',
  validate(checkSchemas),
  h(async (req, res) => ok(res, await geo.checkPincodes(valid(req, checkSchemas).body.pincodes))),
);
