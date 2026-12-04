import type { CashSession } from './cashRegister';

export type CheckoutCashSession = Pick<CashSession, 'id' | 'branch_id' | 'actor_key' | 'operator_id' | 'operator_name' | 'opened_at' | 'closed_at'>;
export type CheckoutCashSnapshot = { actor_key: string; sessions: CheckoutCashSession[]; operator_only?: boolean };

export function checkoutCash(snapshot: CheckoutCashSnapshot & { can_manage?: boolean }, branchId: string, managedSessionId?: string | null) {
  const open = snapshot.sessions.filter(session => session.branch_id === branchId && !session.closed_at)
    .sort((a, b) => b.opened_at.localeCompare(a.opened_at) || b.id.localeCompare(a.id));
  const eligible = snapshot.operator_only ? open.filter(session => session.actor_key === snapshot.actor_key) : open;
  return {
    current: managedSessionId
      ? (snapshot.can_manage ? eligible.find(session => session.id === managedSessionId) : null) ?? null
      : eligible.find(session => session.actor_key === snapshot.actor_key) ?? eligible[0] ?? null,
    others: open.filter(session => session.actor_key !== snapshot.actor_key),
  };
}

export function closedCashMessage(operatorName: string, otherNames: string[]) {
  return otherNames.length
    ? `O caixa de ${operatorName} não está aberto nesta filial. Há caixa aberto de ${otherNames.join(', ')}. Confirme o operador desse caixa ou abra um caixa para o operador atual.`
    : `O caixa de ${operatorName} não está aberto nesta filial. Abra o caixa antes de finalizar.`;
}

export class OperatorSelectionStore {
  constructor(private storage: Pick<Storage, 'getItem' | 'setItem'>, private scope: string) {}
  private get key() { return `distrihub:operator-selection:${this.scope}`; }
  read(): { branchId: string; operatorId: string | null } | null {
    try {
      const value = JSON.parse(this.storage.getItem(this.key) ?? 'null');
      return value && typeof value.branchId === 'string' && (value.operatorId === null || typeof value.operatorId === 'string')
        ? { branchId: value.branchId, operatorId: value.operatorId } : null;
    } catch { return null; }
  }
  save(selection: { branchId: string; operatorId: string | null }) {
    this.storage.setItem(this.key, JSON.stringify({ branchId: selection.branchId, operatorId: selection.operatorId }));
  }
}

export type SavedOperatorSession = {
  operatorId: string; operatorName: string; branchId: string; credential: string; expiresAt: string;
};
export class OperatorSessionStore {
  constructor(private storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, private scope: string) {}
  private get key() { return `distrihub:operator-session:${this.scope}`; }
  read(): SavedOperatorSession | null {
    try {
      const value = JSON.parse(this.storage.getItem(this.key) ?? 'null');
      if (!value || !['operatorId','operatorName','branchId','credential','expiresAt'].every(key => typeof value[key] === 'string')
        || !value.operatorId || !value.branchId || !/^ops_[0-9a-f]{64}$/.test(value.credential)
        || !(Date.parse(value.expiresAt) > Date.now())) return null;
      return value;
    } catch { return null; }
  }
  save(value: SavedOperatorSession) {
    this.storage.setItem(this.key, JSON.stringify({
      operatorId: value.operatorId, operatorName: value.operatorName, branchId: value.branchId,
      credential: value.credential, expiresAt: value.expiresAt,
    }));
  }
  clear() { this.storage.removeItem(this.key); }
}
