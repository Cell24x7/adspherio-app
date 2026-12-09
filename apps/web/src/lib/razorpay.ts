/** Razorpay Checkout (WAL-02): loads checkout.js once and opens the payment window. */
import type { Checkout } from '@adspherio/shared';

const SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

export interface RazorpaySuccess {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayInstance {
  open(): void;
  on(
    event: 'payment.failed',
    handler: (response: { error?: { description?: string } }) => void,
  ): void;
}
type RazorpayConstructor = new (options: Record<string, unknown>) => RazorpayInstance;

let loading: Promise<RazorpayConstructor> | null = null;

function loadScript(): Promise<RazorpayConstructor> {
  const existing = (window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay;
  if (existing) return Promise.resolve(existing);
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      const loaded = (window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay;
      if (loaded) resolve(loaded);
      else reject(new Error('Razorpay did not load'));
    };
    script.onerror = () => {
      loading = null;
      reject(
        new Error('Could not load Razorpay. Check your connection or ad blocker and try again'),
      );
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * Opens Checkout. Resolves with the signed result on success, null when the user closes it, and
 * rejects with the gateway's message when the payment fails.
 */
export async function openRazorpayCheckout(checkout: Checkout): Promise<RazorpaySuccess | null> {
  const Razorpay = await loadScript();
  return new Promise((resolve, reject) => {
    const instance = new Razorpay({
      key: checkout.keyId,
      amount: checkout.amountPaise,
      currency: checkout.currency,
      name: checkout.name,
      description: checkout.description,
      order_id: checkout.orderId,
      prefill: {
        name: checkout.prefill.name,
        email: checkout.prefill.email,
        ...(checkout.prefill.contact ? { contact: checkout.prefill.contact } : {}),
      },
      theme: { color: '#2563EB' },
      handler: (response: RazorpaySuccess) => resolve(response),
      modal: { ondismiss: () => resolve(null), confirm_close: true },
    });
    instance.on('payment.failed', (response) =>
      reject(new Error(response.error?.description ?? 'Payment failed')),
    );
    instance.open();
  });
}
