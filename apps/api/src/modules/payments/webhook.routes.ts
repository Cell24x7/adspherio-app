import express, { Router, type RequestHandler } from 'express';

import { requestContext } from '@/lib/requestContext';

import { handleWebhook } from './payments.service';

/**
 * POST /api/v1/payments/webhooks/razorpay (WAL-02). Mounted before the JSON body parser: the
 * signature is checked on the exact raw bytes Razorpay sent.
 */
export const paymentWebhookRouter: Router = Router();
paymentWebhookRouter.post(
  '/razorpay',
  express.raw({ type: 'application/json', limit: '1mb' }),
  (async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const result = await handleWebhook(
      raw,
      req.get('x-razorpay-signature'),
      req.get('x-razorpay-event-id'),
      requestContext(req),
    );
    res.status(200).json({ success: true, data: result });
  }) as RequestHandler,
);
