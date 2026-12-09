import { Toaster as Sonner } from 'sonner';

/** Toasts (UI-04), bottom right, in brand colours. Use `toast.success(…)` / `toast.error(…)` from 'sonner'. */
export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      richColors
      closeButton
      toastOptions={{ classNames: { toast: 'rounded-card font-sans', title: 'font-semibold' } }}
    />
  );
}
