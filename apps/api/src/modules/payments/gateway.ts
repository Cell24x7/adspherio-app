/**
 * Payment gateways (WAL-02, plan 04 M3/M4). Razorpay over its REST API, or the local `test`
 * gateway that needs no keys and never moves money.
 */
import { createHmac, randomBytes } from 'node:crypto';

import { env } from '@/config/env';
import { safeEqual } from '@/lib/safeEqual';
import { serviceUnavailable } from '@/lib/errors';

export interface GatewayOrder {
  id: string;
  amountPaise: number;
}

export interface GatewayPayment {
  id: string;
  orderId: string;
  /** created | authorized | captured | refunded | failed */
  status: string;
  amountPaise: number;
  method: string | null;
  errorDescription: string | null;
}

export interface GatewayRefund {
  id: string;
  paymentId: string;
  amountPaise: number;
  /** pending | processed | failed */
  status: string;
}

export interface PaymentGateway {
  readonly name: 'razorpay' | 'test';
  readonly keyId: string | null;
  createOrder(input: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
  }): Promise<GatewayOrder>;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  capture(paymentId: string, amountPaise: number): Promise<GatewayPayment>;
  /** WAL-06: refund part or all of a captured payment back to the payer. */
  refund(
    paymentId: string,
    amountPaise: number,
    notes: Record<string, string>,
  ): Promise<GatewayRefund>;
  fetchRefund(refundId: string): Promise<GatewayRefund>;
  /** Signature sent to the browser after Checkout: HMAC(order_id|payment_id). */
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean;
  /** Webhook signature: HMAC of the raw request body. */
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
}

const hmac = (secret: string, data: string | Buffer) =>
  createHmac('sha256', secret).update(data).digest('hex');

interface RazorpayPaymentJson {
  id: string;
  order_id: string;
  status: string;
  amount: number;
  method?: string | null;
  error_description?: string | null;
}

const toPayment = (json: RazorpayPaymentJson): GatewayPayment => ({
  id: json.id,
  orderId: json.order_id,
  status: json.status,
  amountPaise: json.amount,
  method: json.method ?? null,
  errorDescription: json.error_description ?? null,
});

interface RazorpayRefundJson {
  id: string;
  payment_id: string;
  amount: number;
  status: string;
}

const toRefund = (json: RazorpayRefundJson): GatewayRefund => ({
  id: json.id,
  paymentId: json.payment_id,
  amountPaise: json.amount,
  status: json.status,
});

export function createRazorpayGateway(
  keys: { keyId: string; keySecret: string; webhookSecret: string },
  fetchImpl: typeof fetch = fetch,
  baseUrl = 'https://api.razorpay.com/v1',
): PaymentGateway {
  const auth = `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}`;
  async function call<T>(
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown } = { method: 'GET' },
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method: init.method,
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw serviceUnavailable('The payment service is not reachable. Please try again');
    }
    const json = (await res.json().catch(() => ({}))) as T & { error?: { description?: string } };
    if (!res.ok) {
      throw serviceUnavailable(`Payment service error: ${json.error?.description ?? res.status}`);
    }
    return json;
  }
  return {
    name: 'razorpay',
    keyId: keys.keyId,
    async createOrder({ amountPaise, receipt, notes }) {
      const order = await call<{ id: string; amount: number }>('/orders', {
        method: 'POST',
        body: { amount: amountPaise, currency: 'INR', receipt, notes },
      });
      return { id: order.id, amountPaise: order.amount };
    },
    async fetchPayment(paymentId) {
      return toPayment(
        await call<RazorpayPaymentJson>(`/payments/${encodeURIComponent(paymentId)}`),
      );
    },
    async capture(paymentId, amountPaise) {
      return toPayment(
        await call<RazorpayPaymentJson>(`/payments/${encodeURIComponent(paymentId)}/capture`, {
          method: 'POST',
          body: { amount: amountPaise, currency: 'INR' },
        }),
      );
    },
    async refund(paymentId, amountPaise, notes) {
      return toRefund(
        await call<RazorpayRefundJson>(`/payments/${encodeURIComponent(paymentId)}/refund`, {
          method: 'POST',
          body: { amount: amountPaise, speed: 'normal', notes },
        }),
      );
    },
    async fetchRefund(refundId) {
      return toRefund(await call<RazorpayRefundJson>(`/refunds/${encodeURIComponent(refundId)}`));
    },
    verifyCheckoutSignature(orderId, paymentId, signature) {
      return safeEqual(hmac(keys.keySecret, `${orderId}|${paymentId}`), signature);
    },
    verifyWebhookSignature(rawBody, signature) {
      return safeEqual(hmac(keys.webhookSecret, rawBody), signature);
    },
  };
}

/**
 * Local test gateway (PAYMENTS_PROVIDER=test, local and test only). Orders get `order_test_…` ids;
 * the web app's "Test payment" dialog calls the test complete endpoint instead of Razorpay.
 */
export const testGateway: PaymentGateway = {
  name: 'test',
  keyId: null,
  createOrder({ amountPaise }) {
    return Promise.resolve({
      id: `order_test_${randomBytes(9).toString('base64url')}`,
      amountPaise,
    });
  },
  fetchPayment() {
    return Promise.reject(serviceUnavailable('The test gateway has no payments to fetch'));
  },
  capture() {
    return Promise.reject(serviceUnavailable('The test gateway cannot capture'));
  },
  // Test refunds are processed at once (no money moves).
  refund(paymentId, amountPaise) {
    return Promise.resolve({
      id: `rfnd_test_${randomBytes(9).toString('base64url')}`,
      paymentId,
      amountPaise,
      status: 'processed',
    });
  },
  fetchRefund(refundId) {
    return Promise.resolve({ id: refundId, paymentId: '', amountPaise: 0, status: 'processed' });
  },
  verifyCheckoutSignature: () => false,
  verifyWebhookSignature: () => false,
};

let gateway: PaymentGateway | undefined;

export function getGateway(): PaymentGateway {
  if (gateway) return gateway;
  if (env.PAYMENTS_PROVIDER === 'test') {
    gateway = testGateway;
  } else {
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.RAZORPAY_WEBHOOK_SECRET) {
      throw serviceUnavailable('Payments are not set up');
    }
    gateway = createRazorpayGateway({
      keyId: env.RAZORPAY_KEY_ID,
      keySecret: env.RAZORPAY_KEY_SECRET,
      webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
    });
  }
  return gateway;
}

/** Tests: use another gateway (for example Razorpay with a fake fetch). */
export function setGatewayForTests(next: PaymentGateway | undefined): void {
  gateway = next;
}
