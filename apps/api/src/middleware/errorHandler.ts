import { ErrorCode, ERROR_HTTP_STATUS, type ApiError, type FieldError } from '@adspherio/shared';
import type { ErrorRequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';

import { AppError } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { captureRequestError } from '@/lib/sentry';

interface Normalised {
  code: ErrorCode;
  message: string;
  details?: FieldError[];
}

function hasProperty<K extends string>(value: unknown, key: K): value is Record<K, unknown> {
  return typeof value === 'object' && value !== null && key in value;
}

function normalise(error: unknown, exposeInternal: boolean): Normalised {
  if (error instanceof AppError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  }
  if (error instanceof ZodError) {
    return {
      code: ErrorCode.ValidationError,
      message: 'Some fields are invalid',
      details: error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }
  // body-parser errors
  if (hasProperty(error, 'type')) {
    if (error.type === 'entity.too.large') {
      return { code: ErrorCode.PayloadTooLarge, message: 'Request body is too large' };
    }
    if (error.type === 'entity.parse.failed') {
      return { code: ErrorCode.ValidationError, message: 'Request body is not valid JSON' };
    }
  }
  if (error instanceof mongoose.Error.CastError) {
    return {
      code: ErrorCode.ValidationError,
      message: 'Some fields are invalid',
      details: [{ path: error.path, message: `Invalid ${error.kind}` }],
    };
  }
  if (hasProperty(error, 'code') && error.code === 11000) {
    const fields =
      hasProperty(error, 'keyValue') && error.keyValue ? Object.keys(error.keyValue) : [];
    return {
      code: ErrorCode.Conflict,
      message: fields.length ? `${fields.join(', ')} already exists` : 'Already exists',
      details: fields.map((field) => ({ path: field, message: 'Already exists' })),
    };
  }
  return {
    code: ErrorCode.InternalError,
    message: exposeInternal && error instanceof Error ? error.message : 'Something went wrong',
  };
}

/** HTTP status the error handler will send for this error (Sentry reports only 5xx). */
export function httpStatusForError(error: unknown): number {
  return ERROR_HTTP_STATUS[normalise(error, false).code];
}

/**
 * Sends every error in the standard shape `{ success: false, error: { code, message, details?, requestId } }`.
 * `exposeInternal` shows real messages for unexpected errors (local and test only).
 */
export function createErrorHandler(options: { exposeInternal: boolean }): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const normalised = normalise(error, options.exposeInternal);
    const status = ERROR_HTTP_STATUS[normalised.code];
    const requestId = res.locals.requestId;
    const log = (req as { log?: typeof logger }).log ?? logger;
    if (status >= 500) {
      log.error({ err: error, requestId }, 'request failed');
      captureRequestError(error, requestId);
    } else log.debug({ code: normalised.code, requestId }, 'request rejected');

    if (error instanceof AppError && error.retryAfterSeconds) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))));
    }
    const body: ApiError = { success: false, error: { ...normalised, requestId } };
    res.status(status).json(body);
  };
}
