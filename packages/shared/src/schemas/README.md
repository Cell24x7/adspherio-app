# Schemas

Zod schemas shared by the API (request validation) and the web app (forms).

## What lives here now

- `common.ts`: field schemas (email, phone, GSTIN, PAN, IFSC, UPI, domain, money, dates)
- `api.ts`: success and error response envelopes
- `pagination.ts`: list query and list response

## Rules for module schemas (added by each module's task, decision D14 in plan 01)

1. One file per module: `src/schemas/<module>.ts`, for example `auth.ts`, `campaign.ts`.
2. Each endpoint has `<Name>RequestSchema` and `<Name>ResponseSchema`.
3. Request objects are **strict** (`z.strictObject`), so unknown keys are rejected. This also
   blocks MongoDB operator injection such as `{ "$gt": "" }` in request bodies.
4. Types come from `z.infer<typeof Schema>`; never write the same type twice by hand.
5. Money is always whole paise (`paiseSchema`); percentages are basis points (`percentBpsSchema`).
