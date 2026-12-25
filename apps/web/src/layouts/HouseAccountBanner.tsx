import type { AccessTokenResponse } from '@adspherio/shared';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { switchSession } from '@/lib/auth/session';

/** Shown on every page of the house account: whose account this is, and the way back. */
export function HouseAccountBanner() {
  const navigate = useNavigate();
  const back = useMutation({
    mutationFn: () => apiRequest<AccessTokenResponse>('/auth/back-to-admin', { method: 'POST' }),
    onSuccess: (token) => {
      switchSession(token);
      void navigate('/admin/house-ads');
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      void navigate('/login');
    },
  });
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 bg-brand-orange/10 px-6 py-2 text-sm"
    >
      <span>
        You are running <strong>Adspherio house ads</strong> as the super admin.
      </span>
      <Button size="sm" variant="outline" onClick={() => back.mutate()} disabled={back.isPending}>
        {back.isPending ? 'Going back…' : 'Back to Super Admin'}
      </Button>
    </div>
  );
}
