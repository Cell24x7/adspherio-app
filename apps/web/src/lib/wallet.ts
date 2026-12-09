import { apiRequest } from '@/lib/api/client';

/** Query key root of every wallet query (invalidated after a payment). */
export const WALLET_KEY = ['wallet'] as const;

/** Opens an invoice PDF through its short-lived signed link. */
export async function openInvoice(path: string): Promise<void> {
  const { url } = await apiRequest<{ url: string; fileName: string }>(path);
  window.open(url, '_blank', 'noopener');
}
