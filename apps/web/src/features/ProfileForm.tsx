/** Advertiser and publisher profile forms (ACC-01, ACC-02), used in onboarding, resubmit and settings. */
import {
  CATEGORY_SEED,
  INDIAN_STATES,
  advertiserProfileRequestSchema,
  publisherProfileRequestSchema,
  type AdvertiserProfile,
  type AdvertiserProfileRequest,
  type PublisherProfile,
  type PublisherProfileRequest,
} from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { Combobox } from '@/components/ui/combobox';
import { Skeleton } from '@/components/ui/feedback';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  SubmitButton,
  useZodForm,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { apiRequest } from '@/lib/api/client';
import { applyFieldErrors } from '@/lib/api/errors';

const STATE_OPTIONS = INDIAN_STATES.map((state) => ({
  value: state.code,
  label: state.name,
  keywords: [state.code, state.gstCode],
}));
const INDUSTRY_OPTIONS = CATEGORY_SEED.map((category) => ({
  value: category.slug,
  label: category.name,
}));
const ADDRESS_FIELDS = ['address'] as const;

type Role = 'advertiser' | 'publisher';
export const profileQueryKey = (role: Role) => ['profile', role] as const;

export function useProfile<R extends Role>(role: R) {
  return useQuery({
    queryKey: profileQueryKey(role),
    queryFn: () =>
      apiRequest<(R extends 'advertiser' ? AdvertiserProfile : PublisherProfile) | null>(
        `/${role}/profile`,
      ),
  });
}

/** Phone numbers come back as +919876543210; show them as typed (98765 43210). */
const phoneForInput = (phone: string | undefined) =>
  phone?.startsWith('+91') ? phone.slice(3) : (phone ?? '');

function AddressFields({ control }: { control: ReturnType<typeof useZodForm>['control'] }) {
  return (
    <fieldset className="space-y-4">
      <legend className="mb-2 text-sm font-semibold text-brand-navy">Address</legend>
      <FormField
        control={control}
        name="address.line1"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Address line 1</FormLabel>
            <FormControl>
              <Input {...field} value={String(field.value ?? '')} autoComplete="address-line1" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name="address.line2"
        render={({ field }) => (
          <FormItem>
            <FormLabel optional>Address line 2</FormLabel>
            <FormControl>
              <Input {...field} value={String(field.value ?? '')} autoComplete="address-line2" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField
          control={control}
          name="address.city"
          render={({ field }) => (
            <FormItem>
              <FormLabel>City</FormLabel>
              <FormControl>
                <Input {...field} value={String(field.value ?? '')} autoComplete="address-level2" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={control}
          name="address.stateCode"
          render={({ field }) => (
            <FormItem>
              <FormLabel>State</FormLabel>
              <FormControl>
                <Combobox
                  options={STATE_OPTIONS}
                  value={field.value as string | undefined}
                  onChange={field.onChange}
                  placeholder="Choose a state"
                  searchPlaceholder="Search states"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={control}
          name="address.pincode"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Pincode</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={String(field.value ?? '')}
                  inputMode="numeric"
                  maxLength={6}
                  autoComplete="postal-code"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </fieldset>
  );
}

interface FormProps<P> {
  profile: P | null;
  submitLabel: string;
  /** Runs after the profile is saved (for example "submit for approval"). */
  afterSave?: () => Promise<unknown>;
}

export function AdvertiserProfileForm({
  profile,
  submitLabel,
  afterSave,
}: FormProps<AdvertiserProfile>) {
  const client = useQueryClient();
  const form = useZodForm(advertiserProfileRequestSchema, {
    defaultValues: {
      businessName: profile?.businessName ?? '',
      contactPerson: profile?.contactPerson ?? '',
      phone: phoneForInput(profile?.phone),
      address: {
        line1: profile?.address.line1 ?? '',
        line2: profile?.address.line2 ?? '',
        city: profile?.address.city ?? '',
        stateCode: profile?.address.stateCode ?? '',
        pincode: profile?.address.pincode ?? '',
      },
      website: profile?.website ?? '',
      industry: profile?.industry ?? '',
      gstin: profile?.gstin ?? '',
    } as AdvertiserProfileRequest,
  });
  return (
    <Form
      form={form}
      onSubmit={async (values) => {
        const body = {
          ...values,
          website: values.website || undefined,
          gstin: values.gstin || undefined,
          address: { ...values.address, line2: values.address.line2 || undefined },
        };
        try {
          const saved = await apiRequest<AdvertiserProfile>('/advertiser/profile', {
            method: 'PUT',
            body,
          });
          client.setQueryData(profileQueryKey('advertiser'), saved);
          form.reset(form.getValues());
          if (afterSave) await afterSave();
          else toast.success('Profile saved');
        } catch (error) {
          if (
            !applyFieldErrors(error, form.setError, [
              'businessName',
              'contactPerson',
              'phone',
              'website',
              'industry',
              'gstin',
              ...ADDRESS_FIELDS,
            ])
          )
            throw error;
        }
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          control={form.control}
          name="businessName"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Business or brand name</FormLabel>
              <FormControl>
                <Input {...field} autoComplete="organization" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="contactPerson"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Contact person</FormLabel>
              <FormControl>
                <Input {...field} autoComplete="name" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="phone"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Phone</FormLabel>
              <FormControl>
                <Input {...field} type="tel" autoComplete="tel" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="industry"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Industry</FormLabel>
              <FormControl>
                <Combobox
                  options={INDUSTRY_OPTIONS}
                  value={field.value || undefined}
                  onChange={(value) => field.onChange(value ?? '')}
                  placeholder="Choose an industry"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="website"
          render={({ field }) => (
            <FormItem>
              <FormLabel optional>Website</FormLabel>
              <FormControl>
                <Input {...field} value={field.value ?? ''} type="url" placeholder="https://" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="gstin"
          render={({ field }) => (
            <FormItem>
              <FormLabel optional>GSTIN</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={field.value ?? ''}
                  onChange={(event) => field.onChange(event.target.value.toUpperCase())}
                  maxLength={15}
                  placeholder="27ABCDE1234F1Z5"
                />
              </FormControl>
              <FormDescription>
                Shown on your GST invoices. Its state must match your address.
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
      <AddressFields control={form.control as never} />
      <SubmitButton>{submitLabel}</SubmitButton>
    </Form>
  );
}

export function PublisherProfileForm({
  profile,
  submitLabel,
  afterSave,
}: FormProps<PublisherProfile>) {
  const client = useQueryClient();
  const form = useZodForm(publisherProfileRequestSchema, {
    defaultValues: {
      publisherType: profile?.publisherType ?? 'individual',
      displayName: profile?.displayName ?? '',
      phone: phoneForInput(profile?.phone),
      address: {
        line1: profile?.address.line1 ?? '',
        line2: profile?.address.line2 ?? '',
        city: profile?.address.city ?? '',
        stateCode: profile?.address.stateCode ?? '',
        pincode: profile?.address.pincode ?? '',
      },
    } as PublisherProfileRequest,
  });
  const type = form.watch('publisherType');
  return (
    <Form
      form={form}
      onSubmit={async (values) => {
        try {
          const saved = await apiRequest<PublisherProfile>('/publisher/profile', {
            method: 'PUT',
            body: {
              ...values,
              address: { ...values.address, line2: values.address.line2 || undefined },
            },
          });
          client.setQueryData(profileQueryKey('publisher'), saved);
          form.reset(form.getValues());
          if (afterSave) await afterSave();
          else toast.success('Profile saved');
        } catch (error) {
          if (
            !applyFieldErrors(error, form.setError, [
              'publisherType',
              'displayName',
              'phone',
              ...ADDRESS_FIELDS,
            ])
          )
            throw error;
        }
      }}
    >
      <FormField
        control={form.control}
        name="publisherType"
        render={({ field }) => (
          <FormItem>
            <FormLabel>You are</FormLabel>
            <FormControl>
              <RadioGroup value={field.value} onValueChange={field.onChange} className="flex gap-6">
                <label className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value="individual" /> An individual
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value="business" /> A business
                </label>
              </RadioGroup>
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          control={form.control}
          name="displayName"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{type === 'business' ? 'Business name' : 'Full name'}</FormLabel>
              <FormControl>
                <Input {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="phone"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Phone</FormLabel>
              <FormControl>
                <Input {...field} type="tel" autoComplete="tel" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
      <AddressFields control={form.control as never} />
      <p className="text-xs text-muted-foreground">
        KYC (PAN and bank details) is asked for later, before your first payout.
      </p>
      <SubmitButton>{submitLabel}</SubmitButton>
    </Form>
  );
}

/** Loads the profile of the current role and shows the matching form. */
export function ProfileEditor({
  role,
  submitLabel,
  afterSave,
}: {
  role: Role;
  submitLabel: string;
  afterSave?: () => Promise<unknown>;
}) {
  const profile = useProfile(role);
  if (profile.isPending)
    return (
      <div className="space-y-3">
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </div>
    );
  if (profile.isError) return null;
  return role === 'advertiser' ? (
    <AdvertiserProfileForm
      profile={profile.data as AdvertiserProfile | null}
      submitLabel={submitLabel}
      afterSave={afterSave}
    />
  ) : (
    <PublisherProfileForm
      profile={profile.data as PublisherProfile | null}
      submitLabel={submitLabel}
      afterSave={afterSave}
    />
  );
}
