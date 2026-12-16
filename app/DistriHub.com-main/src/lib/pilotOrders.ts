import { supabase } from './supabase';

export type PilotOrderScope = { companyId: string; branchId: string; operatorId?: string | null; credential?: string | null };
export type PickingState = 'awaiting_payment'|'waiting'|'picking'|'checking'|'ready'|'released'|'cancelled';
export type PickingItem = { id: string; name: string; sku: string | null; barcode: string | null; quantity: number; checked: number };
export type PickingOrder = { sale_id: string; sale_number?: number; customer_name: string; delivery_type: string; state: PickingState; revision: number; items: PickingItem[]; created_at: string };
export type PilotProduct = { id: string; name: string; sku: string | null; barcode: string | null; stock: number; control_stock: boolean | null; is_service: boolean; sale_price: number; wholesale_price: number; premium_price?: number | null };
const errors: Record<string,string> = {
  PICKING_DENIED:'Acesso à central não autorizado para esta filial ou operador.',
  PICKING_PAYMENT_REQUIRED:'Confirme o pagamento no PDV ou finalize a venda faturada autorizada.',
  PICKING_STALE:'Outro operador atualizou o pedido. Atualize a fila e tente novamente.',
  PICKING_ORDER_CHANGED:'Os itens da venda mudaram. Confira o pedido antes de continuar.',
  PICKING_INCOMPLETE:'Separe todas as unidades antes de enviar para conferência.',
  PICKING_INVALID_QUANTITY:'Quantidade inválida para o produto.',
  PICKING_NO_PRODUCTS:'O pedido não contém produtos físicos desta filial.',
  PICKING_ORDER_INVALID:'O pedido não está elegível para separação.',
  PICKING_CONVERSATION_DENIED:'Assuma a conversa e confirme o vínculo do cliente.',
  PICKING_PRODUCT_UNAVAILABLE:'Um produto não está mais disponível no cadastro desta filial.',
  PICKING_ORDER_NOT_FOUND:'Pedido não encontrado nesta filial.',
  PICKING_INVALID_TRANSITION:'Atualize a fila antes de continuar.',
};
export async function pilotOrderRequest<T>(scope: PilotOrderScope, action: string, input: Record<string,unknown> = {}, signal?: AbortSignal): Promise<T> {
  if (!supabase) throw new Error('Central de separação indisponível.');
  const request = supabase.rpc('pilot_order_workspace', {
    p_company:scope.companyId, p_branch: scope.branchId, p_operator:scope.operatorId??null,
    p_credential:scope.credential??null, p_action:action, p_input:input,
  });
  const { data,error }=await (signal?request.abortSignal(signal):request);
  if(error) throw new Error(errors[error.message]??'Não foi possível concluir a operação. Confira a conexão e atualize a fila.');
  return data as T;
}
