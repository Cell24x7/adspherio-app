import { kycSubmitSchema, type IfscInfo, type KycInfo } from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageSpinner } from '@/components/ui/feedback';
import { FileUpload } from '@/components/ui/file-upload';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/ui/status-badge';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';

type Method = 'bank_transfer' | 'upi';
type DocType = 'pan_card' | 'cancelled_cheque' | 'gst_certificate';

function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string | undefined;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p className="text-sm text-error">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

/** PAY-02, PAY-03: PAN, bank or UPI, the payout method and the documents. */
export function KycPage() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const current = useQuery({
    queryKey: ['publisher', 'kyc'],
    queryFn: () => apiRequest<KycInfo>('/publisher/kyc'),
  });
  const [pan, setPan] = useState('');
  const [panName, setPanName] = useState('');
  const [gstin, setGstin] = useState('');
  const [holder, setHolder] = useState('');
  const [account, setAccount] = useState('');
  const [accountAgain, setAccountAgain] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [branch, setBranch] = useState<IfscInfo | null>(null);
  const [upi, setUpi] = useState('');
  const [method, setMethod] = useState<Method>('bank_transfer');
  const [docs, setDocs] = useState<Partial<Record<DocType, string>>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  if (current.isPending) return <PageSpinner />;
  const kyc = current.data;
  const hasDoc = (type: DocType) =>
    Boolean(docs[type]) || Boolean(kyc?.documents.some((doc) => doc.type === type));

  const lookup = async () => {
    setBranch(null);
    if (!/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(ifsc.trim())) return;
    try {
      setBranch(await apiRequest<IfscInfo>(`/publisher/kyc/ifsc/${ifsc.trim().toUpperCase()}`));
    } catch (error) {
      setErrors((prev) => ({ ...prev, 'bank.ifsc': errorMessage(error) }));
    }
  };

  const submit = async () => {
    const body = {
      panNumber: pan,
      panName,
      ...(gstin.trim() ? { gstin } : {}),
      ...(account || holder || ifsc
        ? {
            bank: {
              holderName: holder,
              accountNumber: account,
              accountNumberAgain: accountAgain,
              ifsc,
            },
          }
        : {}),
      ...(upi.trim() ? { upiId: upi.trim() } : {}),
      preferredMethod: method,
      documents: (Object.entries(docs) as [DocType, string][]).map(([type, fileKey]) => ({
        type,
        fileKey,
      })),
    };
    const parsed = kycSubmitSchema.safeParse(body);
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          parsed.error.issues.map((issue) => [issue.path.join('.'), issue.message]),
        ),
      );
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      await apiRequest('/publisher/kyc', { method: 'PUT', body });
      toast.success('KYC sent for review. We will email you when it is approved.');
      await client.invalidateQueries({ queryKey: ['publisher'] });
      void navigate('/publisher/payouts');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Payout details (KYC)"
        description="Indian tax rules need your PAN before we pay you. Your numbers are encrypted; only the last digits are shown."
      />
      {kyc && kyc.status !== 'not_submitted' ? (
        <Card className="mb-6">
          <CardContent className="flex flex-wrap items-center gap-3 pt-6 text-sm">
            <StatusBadge status={kyc.status} />
            {kyc.pan ? (
              <span>
                PAN ••••{kyc.pan.last4} ({kyc.pan.name})
              </span>
            ) : null}
            {kyc.bank ? (
              <span>
                · {kyc.bank.bankName ?? kyc.bank.ifsc} ••••{kyc.bank.accountLast4}
              </span>
            ) : null}
            {kyc.upi ? <span>· UPI {kyc.upi.masked}</span> : null}
            {kyc.rejectionNote ? (
              <Alert tone="error" className="w-full">
                {kyc.rejectionNote}
              </Alert>
            ) : null}
            <p className="w-full text-muted-foreground">
              Sending the form again replaces these details and starts a new review.
            </p>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>PAN</CardTitle>
            <CardDescription>
              As printed on your PAN card. Businesses use the business PAN.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field id="pan" label="PAN number" error={errors.panNumber}>
              <Input
                id="pan"
                value={pan}
                onChange={(event) => setPan(event.target.value.toUpperCase())}
                placeholder="ABCDE1234F"
                maxLength={10}
                autoComplete="off"
              />
            </Field>
            <Field id="pan-name" label="Name on the PAN card" error={errors.panName}>
              <Input
                id="pan-name"
                value={panName}
                onChange={(event) => setPanName(event.target.value)}
              />
            </Field>
            <Field
              id="gstin"
              label="GSTIN (optional)"
              error={errors.gstin}
              hint="Only if you are registered for GST."
            >
              <Input
                id="gstin"
                value={gstin}
                onChange={(event) => setGstin(event.target.value.toUpperCase())}
                maxLength={15}
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>How we pay you</CardTitle>
            <CardDescription>
              Add a bank account, a UPI ID, or both, and choose the default.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div role="radiogroup" aria-label="Payout method" className="flex gap-2">
              {(['bank_transfer', 'upi'] as const).map((item) => (
                <Button
                  key={item}
                  type="button"
                  role="radio"
                  aria-checked={method === item}
                  variant={method === item ? 'default' : 'outline'}
                  onClick={() => setMethod(item)}
                >
                  {item === 'bank_transfer' ? 'Bank transfer' : 'UPI'}
                </Button>
              ))}
            </div>
            {errors.preferredMethod ? (
              <p className="text-sm text-error">{errors.preferredMethod}</p>
            ) : null}
            <Field
              id="holder"
              label="Account holder name"
              error={errors['bank.holderName'] ?? errors.bank}
            >
              <Input
                id="holder"
                value={holder}
                onChange={(event) => setHolder(event.target.value)}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="account" label="Account number" error={errors['bank.accountNumber']}>
                <Input
                  id="account"
                  inputMode="numeric"
                  value={account}
                  onChange={(event) => setAccount(event.target.value.replace(/\D/g, ''))}
                  autoComplete="off"
                />
              </Field>
              <Field
                id="account-again"
                label="Account number again"
                error={errors['bank.accountNumberAgain']}
              >
                <Input
                  id="account-again"
                  inputMode="numeric"
                  value={accountAgain}
                  onChange={(event) => setAccountAgain(event.target.value.replace(/\D/g, ''))}
                  autoComplete="off"
                  onPaste={(event) => event.preventDefault()}
                />
              </Field>
            </div>
            <Field
              id="ifsc"
              label="IFSC"
              error={errors['bank.ifsc']}
              hint={
                branch
                  ? `${branch.bank}, ${branch.branch}${branch.city ? `, ${branch.city}` : ''}`
                  : 'We look up the bank and branch for you.'
              }
            >
              <Input
                id="ifsc"
                value={ifsc}
                onChange={(event) => setIfsc(event.target.value.toUpperCase())}
                onBlur={() => void lookup()}
                maxLength={11}
                placeholder="HDFC0001234"
              />
            </Field>
            <Field id="upi" label="UPI ID" error={errors.upiId} hint="For example name@okhdfcbank.">
              <Input
                id="upi"
                value={upi}
                onChange={(event) => setUpi(event.target.value)}
                autoComplete="off"
              />
            </Field>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Documents</CardTitle>
          <CardDescription>
            PDF, JPG or PNG up to 5 MB. Kept private; only our finance team can open them.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          {(
            [
              ['pan_card', 'PAN card'],
              ['cancelled_cheque', 'Cancelled cheque or bank statement'],
            ] as const
          ).map(([type, label]) => (
            <div key={type} className="space-y-2">
              <p className="text-sm font-medium text-brand-navy">
                {label}{' '}
                {hasDoc(type) && !docs[type] ? (
                  <span className="text-xs font-normal text-success">· on file</span>
                ) : null}
              </p>
              <FileUpload
                purpose="kyc_document"
                onUploaded={(file) => setDocs((prev) => ({ ...prev, [type]: file.key }))}
                onCleared={() => setDocs((prev) => ({ ...prev, [type]: undefined }))}
              />
            </div>
          ))}
          {errors.documents ? <p className="text-sm text-error">{errors.documents}</p> : null}
        </CardContent>
      </Card>

      <div className="mt-6 flex justify-end gap-2">
        <Button variant="outline" onClick={() => void navigate('/publisher/payouts')}>
          Cancel
        </Button>
        <Button disabled={saving} onClick={() => void submit()}>
          Send for review
        </Button>
      </div>
    </>
  );
}
