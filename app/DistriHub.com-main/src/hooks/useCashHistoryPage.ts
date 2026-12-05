import { useEffect, useState } from 'react';
import type { CashSession } from '../lib/cashRegister';

export type CashHistoryPage = { sessions: CashSession[]; total: number };
export type ReadCashHistory = (status: 'fechados' | 'todos', actor: string | null, offset: number, signal: AbortSignal) => Promise<CashHistoryPage>;
export type CashHistorySummary = { day: string; day_totals: Record<string, number>; closed_count: number; operators: Record<string, string> };

export function useCashHistoryPage(
  read: ReadCashHistory | undefined, status: 'fechados' | 'todos', actor: string | null,
  page: number, version: CashHistorySummary | null,
) {
  const [result, setResult] = useState<{ read: ReadCashHistory; status: string; actor: string | null; page: number;
    version: CashHistorySummary | null; data: CashHistoryPage | null } | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    setResult(null);
    const save = (data: CashHistoryPage | null) => {
      if (!controller.signal.aborted) setResult({ read, status, actor, page, version, data });
    };
    void read(status, actor, page * 25, controller.signal).then(save, () => save(null));
    return () => controller.abort();
  }, [read, status, actor, page, version, retryVersion]);
  const current = read && result?.read === read && result.status === status && result.actor === actor &&
    result.page === page && result.version === version ? result : null;
  return { data: current?.data ?? null, error: Boolean(current && !current.data),
    retry: () => setRetryVersion(value => value + 1) };
}
