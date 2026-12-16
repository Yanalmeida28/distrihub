import { useCallback, useEffect, useRef, useState } from 'react';
import { Boxes, ClipboardCheck, RefreshCw, ScanLine } from 'lucide-react';
import { pilotOrderRequest, type PickingOrder, type PickingState, type PilotOrderScope } from '../../lib/pilotOrders';
import './PickingModule.css';

const names: Record<PickingState,string>={
  awaiting_payment:'Aguardando pagamento',waiting:'Aguardando separação',picking:'Em separação',
  checking:'Em conferência',ready:'Pronto para liberar',released:'Liberado',cancelled:'Cancelado',
};
type Props=PilotOrderScope&{ active:boolean };
export default function PickingModule({ companyId,branchId,operatorId,credential,active }:Props){
  const [filter,setFilter]=useState('active');
  const [page,setPage]=useState(0);
  const [rows,setRows]=useState<PickingOrder[]>([]);
  const [selected,setSelected]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [more,setMore]=useState(false);
  const [scan,setScan]=useState('');
  const [revision,refresh]=useState(0);
  const pending=useRef(false);
  const rpc=useCallback(<T,>(action:string,input:Record<string,unknown>,signal?:AbortSignal)=>
    pilotOrderRequest<T>({companyId,branchId,operatorId,credential},action,input,signal),[companyId,branchId,operatorId,credential]);
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try{
        const result=await rpc<PickingOrder[]>('list',{filter,page},controller.signal);
        if(controller.signal.aborted)return;
        setRows(result.slice(0,50));setMore(result.length>50);setLoading(false);
      }catch(e){if(!controller.signal.aborted){setLoading(false);setError(e instanceof Error?e.message:'Falha ao ler a fila.');}}
      finally{if(!controller.signal.aborted)timer=setTimeout(()=>{void load();},12000);}
    }
    void load();return()=>{controller.abort();clearTimeout(timer);};
  },[active,filter,page,revision,rpc]);
  const order=rows.find(row=>row.sale_id===selected);
  async function mutate(action:string,input:Record<string,unknown>={}){
    if(!order||pending.current||busy)return;
    pending.current=true;setBusy(true);setError('');
    try{
      const result=await rpc<{ state:PickingState; revision:number;items:PickingOrder['items'] }>(action,{saleId:order.sale_id,revision:order.revision,...input});
      setRows(old=>old.map(row=>row.sale_id===order.sale_id?{...row,...result}:row));
      setScan('');
    }catch(e){setError(e instanceof Error?e.message:'Não foi possível concluir.');}
    finally{pending.current=false;setBusy(false);refresh(n=>n+1);}
  }
  function scanItem(event:React.FormEvent){
    event.preventDefault();
    if(!order||busy)return;
    const matches=order.items.filter(i=>i.barcode===scan.trim()||i.sku===scan.trim());
    if(matches.length!==1){setError('Código não encontrado ou ambíguo. Confira pelo nome do produto.');return;}
    const item=matches[0];
    if(item.checked>=item.quantity){setError('Todas as unidades deste produto já foram registradas.');return;}
    void mutate('set_count',{productId:item.id,quantity:item.checked+1});
  }
  const total=order?.items.reduce((sum,item)=>sum+item.quantity,0)??0;
  const checked=order?.items.reduce((sum,item)=>sum+item.checked,0)??0;
  return <section className="module-card picking-module" aria-label="Central de separação">
    <div className="module-header"><div><h3>Central de separação</h3><p>Pedidos encaminhados para separação nesta filial. O pagamento é confirmado pelo PDV.</p></div><button className="btn-secondary" type="button" disabled={busy} onClick={()=>{setError('');refresh(n=>n+1);}}><RefreshCw size={15}/> Atualizar</button></div>
    {error&&<p role="alert">{error}</p>}
    <label>Etapa<select value={filter} disabled={busy} onChange={e=>{setSelected(null);setRows([]);setPage(0);setLoading(true);setFilter(e.target.value);}}>
      <option value="active">Em operação</option>{Object.entries(names).map(([key,value])=><option value={key} key={key}>{value}</option>)}<option value="all">Todas</option>
    </select></label>
    <div className="picking-grid">
      <div className="picking-queue">
        {loading&&<p role="status">Carregando pedidos…</p>}
        {!loading&&!rows.length&&<p>Nenhum pedido nesta etapa. Encaminhe um pedido em aberto à separação.</p>}
        {rows.map(row=><button type="button" disabled={busy} key={row.sale_id} className="picking-row btn-secondary" aria-pressed={selected===row.sale_id} onClick={()=>{setSelected(row.sale_id);setError('');setScan('');}}><strong>Pedido #{row.sale_number??row.sale_id.slice(0,8)}</strong><span>{row.customer_name||'Cliente'}</span><small>{names[row.state]}</small></button>)}
        <div className="picking-actions">{page>0&&<button className="btn-secondary" disabled={busy} onClick={()=>{setSelected(null);setPage(n=>n-1);}}>Anteriores</button>}{more&&<button className="btn-secondary" disabled={busy} onClick={()=>{setSelected(null);setPage(n=>n+1);}}>Mais pedidos</button>}</div>
      </div>
      <div className="picking-details">
        {order?<><h4>Pedido #{order.sale_number??order.sale_id.slice(0,8)}</h4><p>{names[order.state]} · {order.delivery_type==='entrega'?'Entrega':'Retirada/balcão'}</p>
          {order.state==='awaiting_payment'&&<p>Finalize o pedido pelo caixa após confirmar o recebimento ou autorizar a venda faturada. A fila será atualizada automaticamente.</p>}
          {order.state==='waiting'&&<button className="module-submit-btn" disabled={busy} onClick={()=>void mutate('start')}><Boxes size={16}/> Iniciar separação</button>}
          {total>0&&<><div className="picking-progress"><progress value={checked} max={total}/><span>{checked}/{total} unidades</span></div>
          {order.state==='picking'&&<form className="picking-scan" onSubmit={scanItem}><label>Código de barras ou SKU<input value={scan} onChange={e=>setScan(e.target.value)} disabled={busy} maxLength={100} placeholder="Digite ou use um leitor"/></label><button type="submit" className="btn-secondary" disabled={!scan.trim()||busy}><ScanLine size={15}/> Conferir 1</button></form>}
          <div className="picking-items">{order.items.map(item=><div key={item.id} className="picking-item"><div><strong>{item.name}</strong><small>{item.sku||item.barcode||''}</small></div><div className="picking-count">
            {order.state==='picking'&&<button className="btn-secondary" aria-label={'Diminuir '+item.name} disabled={busy||item.checked<=0} onClick={()=>void mutate('set_count',{productId:item.id,quantity:item.checked-1})}>−</button>}
            <strong>{item.checked}/{item.quantity}</strong>{order.state==='picking'&&<button className="btn-secondary" aria-label={'Adicionar '+item.name} disabled={busy||item.checked>=item.quantity} onClick={()=>void mutate('set_count',{productId:item.id,quantity:item.checked+1})}>+</button>}
          </div></div>)}</div></>}
          <div className="picking-actions">
            {order.state==='picking'&&<button className="module-submit-btn" disabled={busy||checked!==total||!total} onClick={()=>void mutate('check')}><ClipboardCheck size={15}/> Enviar para conferência</button>}
            {order.state==='checking'&&<><button className="btn-secondary" disabled={busy} onClick={()=>void mutate('reopen')}>Corrigir separação</button><button className="module-submit-btn" disabled={busy} onClick={()=>void mutate('ready')}>Confirmar conferência</button></>}
            {order.state==='ready'&&<button className="module-submit-btn" disabled={busy} onClick={()=>void mutate('release')}>{order.delivery_type==='entrega'?'Liberar para entrega':'Liberar para retirada'}</button>}
            {order.state==='released'&&<p role="status">Pedido liberado. {order.delivery_type==='entrega'?'Acompanhe pelo módulo Entregas.':'Disponível para retirada no balcão.'}</p>}
          </div>
        </>:<p>Selecione um pedido para acompanhar os itens.</p>}
      </div>
    </div>
  </section>;
}
