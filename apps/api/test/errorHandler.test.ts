import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { AppError, conflict } from '@/lib/errors';
import { createErrorHandler } from '@/middleware/errorHandler';
import { requestId } from '@/middleware/requestId';

function appThatThrows(error: unknown) {
  const app = express();
  app.use(requestId);
  app.get('/', () => {
    throw error;
  });
  app.use(createErrorHandler({ exposeInternal: false }));
  return app;
}

describe('error handler', () => {
  it('AppError keeps its code and status', async () => {
    const res = await request(appThatThrows(conflict('Email already used'))).get('/');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CONFLICT', message: 'Email already used' });
  });

  it('Mongoose CastError → 400', async () => {
    const castError = new mongoose.Error.CastError('ObjectId', 'abc', '_id');
    const res = await request(appThatThrows(castError)).get('/');
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('_id');
  });

  it('duplicate key → 409 naming the field', async () => {
    const duplicate = Object.assign(new Error('E11000'), {
      code: 11000,
      keyValue: { email: 'a@b.com' },
    });
    const res = await request(appThatThrows(duplicate)).get('/');
    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe('email already exists');
  });

  it('AppError with details passes them through', async () => {
    const error = new AppError('VALIDATION_ERROR', 'Bad', [{ path: 'x', message: 'y' }]);
    const res = await request(appThatThrows(error)).get('/');
    expect(res.body.error.details).toEqual([{ path: 'x', message: 'y' }]);
  });
});
