import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';

type PilotScope = {
  enabled: boolean;
  authUserId?: string;
  companyId?: string;
  branchId: string;
  operatorId?: string | null;
  credential?: string | null;
};

export function useAtendimentoPilot({ enabled, authUserId, companyId, branchId, operatorId, credential }: PilotScope): boolean {
  const scope = useMemo(
    () => enabled && authUserId && companyId && branchId
      ? { authUserId, companyId, branchId, operatorId: operatorId ?? null, credential: credential ?? null }
      : null,
    [enabled, authUserId, companyId, branchId, operatorId, credential],
  );
  const [allowedScope, setAllowedScope] = useState<typeof scope>(null);

  useEffect(() => {
    const client = supabase;
    if (!scope || !client) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const { data, error } = await client.rpc('atendimento_workspace', {
          p_company: scope.companyId,
          p_branch: scope.branchId,
          p_operator: scope.operatorId,
          p_credential: scope.credential,
          p_action: 'pilot_access',
          p_input: {},
        }).abortSignal(controller.signal);
        if (!controller.signal.aborted) {
          setAllowedScope(!error && data?.enabled === true ? scope : null);
        }
      } catch {
        if (!controller.signal.aborted) setAllowedScope(null);
      }
    })();
    return () => controller.abort();
  }, [scope]);

  // Even before the effect runs, a branch, login or credential change closes
  // the gate until the server explicitly authorizes the new scope.
  return scope !== null && allowedScope === scope;
}
