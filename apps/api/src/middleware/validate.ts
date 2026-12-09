import type { Request, RequestHandler } from 'express';
import type { z } from 'zod';

export interface ValidationSchemas {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
}

type Output<T> = T extends z.ZodType ? z.output<T> : undefined;

export interface Validated<S extends ValidationSchemas> {
  body: Output<S['body']>;
  query: Output<S['query']>;
  params: Output<S['params']>;
}

/**
 * Validates body, query and params with Zod and stores the parsed values in `req.valid`.
 * Express 5 makes `req.query` read-only, so parsed values are never written back to `req`.
 * Validation errors go to the error handler (400 with field details).
 */
export function validate<S extends ValidationSchemas>(schemas: S): RequestHandler {
  return (req, _res, next) => {
    try {
      req.valid = {
        body: schemas.body ? schemas.body.parse(req.body) : undefined,
        query: schemas.query ? schemas.query.parse(req.query) : undefined,
        params: schemas.params ? schemas.params.parse(req.params) : undefined,
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}

/** Typed access to the values parsed by `validate(schemas)` for the same schemas. */
export function valid<S extends ValidationSchemas>(req: Request, _schemas: S): Validated<S> {
  if (!req.valid) throw new Error('valid() called on a route without validate()');
  return req.valid as Validated<S>;
}
