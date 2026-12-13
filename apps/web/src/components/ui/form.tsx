/**
 * Form standards (UI-05): react-hook-form + Zod resolver with the shared schemas, errors under
 * each field (server errors included), a warning before leaving unsaved changes, and submit
 * buttons that are disabled while saving.
 */
import { zodResolver } from '@hookform/resolvers/zod';
import {
  cloneElement,
  createContext,
  useContext,
  useEffect,
  useId,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  Controller,
  FormProvider,
  useForm,
  useFormContext,
  useFormState,
  type ControllerProps,
  type FieldPath,
  type FieldValues,
  type UseFormProps,
  type UseFormReturn,
} from 'react-hook-form';
import { useBlocker } from 'react-router';
import type { z } from 'zod';

import { cn } from '@/lib/utils';

import { Button, type ButtonProps } from './button';
import { ConfirmDialog } from './confirm-dialog';
import { Label } from './label';

/** `useForm` with the Zod resolver; input and output types come from the schema. */
export function useZodForm<S extends z.ZodType<FieldValues, FieldValues>>(
  schema: S,
  options: Omit<UseFormProps<z.input<S>, unknown, z.output<S>>, 'resolver'> = {},
): UseFormReturn<z.input<S>, unknown, z.output<S>> {
  return useForm<z.input<S>, unknown, z.output<S>>({
    mode: 'onTouched',
    ...options,
    resolver: zodResolver(schema as never) as never,
  });
}

/** Wraps a form: provides the context and blocks leaving with unsaved changes. */
export function Form<T extends FieldValues, O extends FieldValues>({
  form,
  onSubmit,
  children,
  className,
  warnOnLeave = true,
}: {
  form: UseFormReturn<T, unknown, O>;
  onSubmit: (values: O) => Promise<unknown> | void;
  children: ReactNode;
  className?: string;
  /** Default true: ask before leaving the page with unsaved changes. */
  warnOnLeave?: boolean;
}) {
  return (
    <FormProvider {...form}>
      <form
        noValidate
        className={cn('space-y-5', className)}
        onSubmit={(event) => {
          void form.handleSubmit(async (values) => {
            await onSubmit(values);
          })(event);
        }}
      >
        {children}
      </form>
      {warnOnLeave ? <UnsavedChangesGuard /> : null}
    </FormProvider>
  );
}

/** Asks before leaving the page (in-app links and browser tab close) with unsaved changes. */
export function UnsavedChangesGuard() {
  const { isDirty, isSubmitting, isSubmitSuccessful } = useFormState();
  const dirty = isDirty && !isSubmitting && !isSubmitSuccessful;
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
  return (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      onOpenChange={(open) => {
        if (!open && blocker.state === 'blocked') blocker.reset();
      }}
      title="Leave without saving?"
      description="You have changes that are not saved. If you leave now, they will be lost."
      confirmLabel="Leave page"
      cancelLabel="Stay"
      destructive
      onConfirm={() => blocker.proceed?.()}
    />
  );
}

interface FieldContextValue {
  name: string;
  id: string;
}
const FieldContext = createContext<FieldContextValue | null>(null);

/** One controlled field: `render={({ field }) => <Input {...field} />}`. */
export function FormField<T extends FieldValues, N extends FieldPath<T>, O = T>(
  props: ControllerProps<T, N, O>,
) {
  const id = useId();
  return (
    <FieldContext.Provider value={{ name: props.name, id }}>
      <Controller {...props} />
    </FieldContext.Provider>
  );
}

function useField() {
  const field = useContext(FieldContext);
  if (!field) throw new Error('Use form parts inside <FormField>');
  const { getFieldState } = useFormContext();
  const state = useFormState({ name: field.name });
  const { error } = getFieldState(field.name, state);
  return {
    ...field,
    error,
    descriptionId: `${field.id}-description`,
    messageId: `${field.id}-message`,
  };
}

/** Label + control + description + error, stacked. */
export function FormItem({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('space-y-1.5', className)} {...props} />;
}

export function FormLabel({
  className,
  optional,
  children,
  ...props
}: ComponentProps<'label'> & { optional?: boolean }) {
  const { id, error } = useField();
  return (
    <Label htmlFor={id} className={cn(error && 'text-destructive', className)} {...props}>
      {children}
      {optional ? <span className="ml-1 font-normal text-muted-foreground">(optional)</span> : null}
    </Label>
  );
}

/** Gives the control its id and ARIA links; wrap exactly one element. */
export function FormControl({
  children,
}: {
  children: React.ReactElement<Record<string, unknown>>;
}) {
  const { id, error, descriptionId, messageId } = useField();
  const describedBy = [descriptionId, error ? messageId : null].filter(Boolean).join(' ');
  return cloneElement(children, {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
  });
}

export function FormDescription({ className, ...props }: ComponentProps<'p'>) {
  const { descriptionId } = useField();
  return (
    <p id={descriptionId} className={cn('text-xs text-muted-foreground', className)} {...props} />
  );
}

export function FormMessage({ className }: { className?: string }) {
  const { error, messageId } = useField();
  if (!error?.message) return null;
  return (
    <p
      id={messageId}
      role="alert"
      className={cn('text-xs font-medium text-destructive', className)}
    >
      {String(error.message)}
    </p>
  );
}

/** Submit button: disabled and labelled "Saving…" while the form submits. */
export function SubmitButton({
  children,
  pendingLabel = 'Saving…',
  disabled,
  ...props
}: ButtonProps & { pendingLabel?: string }) {
  const { isSubmitting } = useFormState();
  return (
    <Button type="submit" disabled={disabled || isSubmitting} aria-busy={isSubmitting} {...props}>
      {isSubmitting ? pendingLabel : children}
    </Button>
  );
}
