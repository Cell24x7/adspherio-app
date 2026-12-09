import type { Response } from 'express';

/** Sends `{ success: true, data, meta? }` with status 200. */
export function ok<T>(res: Response, data: T, meta?: Record<string, unknown>): void {
  res.status(200).json(meta ? { success: true, data, meta } : { success: true, data });
}

/** Sends `{ success: true, data }` with status 201. */
export function created<T>(res: Response, data: T): void {
  res.status(201).json({ success: true, data });
}

/** Sends an empty 204 response. */
export function noContent(res: Response): void {
  res.status(204).end();
}
