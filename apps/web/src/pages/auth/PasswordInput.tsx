import { Eye, EyeOff } from 'lucide-react';
import { useState, type ComponentProps } from 'react';

import { Input } from '@/components/ui/input';

/** Password field with a show/hide button. */
export function PasswordInput(props: ComponentProps<typeof Input>) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input {...props} type={visible ? 'text' : 'password'} className="pr-10" />
      <button
        type="button"
        onClick={() => setVisible((value) => !value)}
        className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
        aria-label={visible ? 'Hide password' : 'Show password'}
      >
        {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

/** Simple strength hint for new passwords (the API enforces the rules). */
export function PasswordHint({ value }: { value: string }) {
  const checks = [
    { ok: value.length >= 8, label: '8+ characters' },
    { ok: /[A-Za-z]/.test(value), label: 'a letter' },
    { ok: /\d/.test(value), label: 'a number' },
    { ok: value.length >= 12, label: '12+ is stronger' },
  ];
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      {checks.map((check) => (
        <li key={check.label} className={check.ok ? 'text-success' : 'text-muted-foreground'}>
          {check.ok ? '✓' : '•'} {check.label}
        </li>
      ))}
    </ul>
  );
}
