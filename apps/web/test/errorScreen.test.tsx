import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';

import { ErrorScreen } from '@/components/ErrorScreen';

describe('ErrorScreen', () => {
  it('shows the message, a reload button and the error id', () => {
    const container = document.createElement('div');
    act(() => createRoot(container).render(<ErrorScreen eventId="abc123" />));
    expect(container.textContent).toContain('Something went wrong');
    expect(container.querySelector('button')?.textContent).toBe('Reload');
    expect(container.textContent).toContain('abc123');
  });
});
