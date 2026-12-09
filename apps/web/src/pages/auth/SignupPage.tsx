import { SIGNUP_ROLES, signupRequestSchema, type SignupRequest } from '@adspherio/shared';
import { Megaphone, MonitorSmartphone } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { Checkbox } from '@/components/ui/checkbox';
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
import { AuthHeading } from '@/layouts/AuthLayout';
import { apiRequest } from '@/lib/api/client';
import { applyFieldErrors } from '@/lib/api/errors';
import { readAttribution } from '@/lib/attribution';
import { SITE_LEGAL } from '@/lib/publicSite';
import { cn } from '@/lib/utils';

import { PasswordHint, PasswordInput } from './PasswordInput';

const ROLES = [
  {
    value: 'advertiser',
    label: 'Advertiser',
    description: 'Run ads on Indian websites',
    icon: Megaphone,
  },
  {
    value: 'publisher',
    label: 'Publisher',
    description: 'Earn from ads on your website',
    icon: MonitorSmartphone,
  },
] as const;

type SignupRole = (typeof SIGNUP_ROLES)[number];

/** `?role=advertiser|publisher` from the website's buttons; anything else is ignored. */
function roleFromQuery(value: string | null): SignupRole {
  return SIGNUP_ROLES.find((role) => role === value) ?? 'advertiser';
}

/**
 * Signup (AUTH-01): role, details, password and consent. The website's UTM tags go with it
 * (plan 08).
 */
export function SignupPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const form = useZodForm(signupRequestSchema, {
    defaultValues: {
      role: roleFromQuery(params.get('role')),
      name: '',
      email: '',
      phone: '',
      password: '',
      acceptTerms: false as unknown as true,
    } as SignupRequest,
  });
  const password = form.watch('password');
  return (
    <>
      <AuthHeading title="Create your account" description="It takes about two minutes." />
      <Form
        form={form}
        warnOnLeave={false}
        onSubmit={async (values) => {
          try {
            const attribution = readAttribution();
            await apiRequest('/auth/signup', {
              method: 'POST',
              auth: false,
              body: attribution ? { ...values, attribution } : values,
            });
            void navigate(`/check-email?email=${encodeURIComponent(values.email)}`, {
              replace: true,
            });
          } catch (error) {
            if (
              !applyFieldErrors(error, form.setError, [
                'role',
                'name',
                'email',
                'phone',
                'password',
                'acceptTerms',
              ])
            )
              throw error;
          }
        }}
      >
        <FormField
          control={form.control}
          name="role"
          render={({ field }) => (
            <FormItem>
              {/* A group, not one input: the label names it instead of pointing at an id. */}
              <FormLabel id="signup-role-label" htmlFor={undefined}>
                I want to
              </FormLabel>
              <div
                role="radiogroup"
                aria-labelledby="signup-role-label"
                className="grid grid-cols-2 gap-3"
              >
                {ROLES.map((role) => (
                  <button
                    key={role.value}
                    type="button"
                    role="radio"
                    aria-checked={field.value === role.value}
                    onClick={() => field.onChange(role.value)}
                    className={cn(
                      'flex flex-col items-start gap-1 rounded-control border p-3 text-left transition-colors',
                      field.value === role.value
                        ? 'border-primary bg-brand-light-blue'
                        : 'hover:border-primary/50',
                    )}
                  >
                    <role.icon className="size-5 text-brand-blue" />
                    <span className="text-sm font-semibold text-brand-navy">{role.label}</span>
                    <span className="text-xs text-muted-foreground">{role.description}</span>
                  </button>
                ))}
              </div>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Your name</FormLabel>
              <FormControl>
                <Input {...field} autoComplete="name" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Work email</FormLabel>
              <FormControl>
                <Input {...field} type="email" autoComplete="email" />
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
              <FormLabel>Mobile number</FormLabel>
              <FormControl>
                <Input {...field} type="tel" autoComplete="tel" placeholder="98765 43210" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Password</FormLabel>
              <FormControl>
                <PasswordInput {...field} autoComplete="new-password" />
              </FormControl>
              <PasswordHint value={password} />
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="acceptTerms"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-start gap-2">
                <FormControl>
                  <Checkbox
                    checked={field.value === true}
                    onCheckedChange={(checked) => field.onChange(checked === true)}
                    onBlur={field.onBlur}
                  />
                </FormControl>
                <FormDescription className="text-sm text-foreground">
                  I accept the{' '}
                  <a
                    href={SITE_LEGAL.terms}
                    target="_blank"
                    rel="noreferrer"
                    className="text-brand-blue hover:underline"
                  >
                    Terms of Service
                  </a>{' '}
                  and the{' '}
                  <a
                    href={SITE_LEGAL.privacy}
                    target="_blank"
                    rel="noreferrer"
                    className="text-brand-blue hover:underline"
                  >
                    Privacy Policy
                  </a>
                  .
                </FormDescription>
              </div>
              <FormMessage />
            </FormItem>
          )}
        />
        <SubmitButton className="w-full" pendingLabel="Creating account…">
          Create account
        </SubmitButton>
      </Form>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        Already have an account?{' '}
        <Link to="/login" className="font-medium text-brand-blue hover:underline">
          Log in
        </Link>
      </p>
    </>
  );
}
