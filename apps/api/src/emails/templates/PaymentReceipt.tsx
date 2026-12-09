import { personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, KeyValueTable, Layout, Paragraph } from '../components';

/** WAL-02/04: wallet top-up receipt; the GST invoice PDF is attached. Amounts come formatted. */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  credit: z.string().min(1).max(40),
  gst: z.string().min(1).max(40),
  total: z.string().min(1).max(40),
  invoiceNumber: z.string().min(1).max(60),
  paidOn: z.string().min(1).max(60),
  walletUrl: z.url(),
});
export type PaymentReceiptProps = z.infer<typeof propsSchema>;

export const subject = (props: PaymentReceiptProps): string =>
  `Payment received: ${props.credit} added to your Adspherio wallet`;

export function PaymentReceipt({
  brand,
  name,
  credit,
  gst,
  total,
  invoiceNumber,
  paidOn,
  walletUrl,
}: PaymentReceiptProps & { brand: Brand }) {
  return (
    <Layout
      brand={brand}
      preview={`${credit} is now in your wallet. Your GST invoice is attached.`}
    >
      <Heading>Payment received</Heading>
      <Paragraph>
        Hi {name}, thank you. {credit} has been added to your Adspherio wallet.
      </Paragraph>
      <KeyValueTable
        rows={[
          { label: 'Wallet credit', value: credit },
          { label: 'GST', value: gst },
          { label: 'Total paid', value: total, strong: true },
          { label: 'Invoice', value: invoiceNumber },
          { label: 'Paid on', value: paidOn },
        ]}
      />
      <Paragraph>
        Your GST tax invoice is attached as a PDF. You can also download it from the wallet page.
      </Paragraph>
      <Button href={walletUrl}>Open wallet</Button>
    </Layout>
  );
}

PaymentReceipt.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Riya',
  credit: '₹1,000.00',
  gst: '₹180.00',
  total: '₹1,180.00',
  invoiceNumber: 'ADS/2026-27/000001',
  paidOn: '08 Dec 2026, 10:30 am',
  walletUrl: 'http://localhost:5173/advertiser/wallet',
} satisfies PaymentReceiptProps & { brand: Brand };

export default PaymentReceipt;
