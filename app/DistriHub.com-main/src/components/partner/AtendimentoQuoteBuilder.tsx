import { useState, useRef } from 'react';
import { PackageSearch } from 'lucide-react';
import type { PartnerCustomer, PartnerSale, SaleItem, CustomerType, DeliveryType } from '../../types';
import { customerPriceTable, pdvTotal, productTablePrice, validSalePrice, type CustomPriceList } from '../../lib/pdv';
import { pilotOrderRequest, type PilotOrderScope, type PilotProduct } from '../../lib/pilotOrders';
import { money } from '../../utils';

export type AtendimentoPreSale = {
  customer_id: string; customer_name: string; customer_type: CustomerType;
  items: SaleItem[]; total: number; freight_fee: number; delivery_type: DeliveryType; branch_id: string;
};
type Props = PilotOrderScope & {
  customer?: PartnerCustomer; priceLists?: readonly CustomPriceList[];
  createPreSale?: (sale: AtendimentoPreSale)=>Promise<PartnerSale>;
  onCreated:(sale:PartnerSale)=>void;
};
type CartRow={ product:PilotProduct; quantity:number };
export default function AtendimentoQuoteBuilder({companyId,branchId,operatorId,credential,customer,priceLists,createPreSale,onCreated}:Props){
  const [term,setTerm]=useState('');
  const [results,setResults]=useState<PilotProduct[]>([]);
  const [cart,setCart]=useState<CartRow[]>([]);
  const [searched,setSearched]=useState(false);
  const [busy,setBusy]=useState(false);
  const [delivery,setDelivery]=useState<DeliveryType>('retirada');
  const [freight,setFreight]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [error,setError]=useState('');
  const pending=useRef(false);
  const table=customerPriceTable(customer,customer?.customer_type==='atacado'?'atacado':'varejo');
  function price(product:PilotProduct){return productTablePrice(product,table,priceLists);}
  function change(product:PilotProduct,quantity:number){
    const max=product.is_service||product.control_stock===false?99999:Math.max(0,product.stock);
    if(!Number.isInteger(quantity)||quantity<0||quantity>max){setError('Quantidade acima do estoque consultado.');return;}
    setError('');setConfirmed(false);
    setCart(rows=>quantity===0?rows.filter(r=>r.product.id!==product.id):rows.some(r=>r.product.id===product.id)?rows.map(r=>r.product.id===product.id?{product,quantity}:r):[...rows,{product,quantity}]);
  }
  async function search(event:React.FormEvent){
    event.preventDefault();if(pending.current||term.trim().length<2)return;
    pending.current=true;setBusy(true);setError('');setSearched(false);setResults([]);
    try{const found=await pilotOrderRequest<PilotProduct[]>({companyId,branchId,operatorId,credential},'lookup',{search:term});setResults(found);setSearched(true);}
    catch(e){setError(e instanceof Error?e.message:'Não foi possível consultar.');}
    finally{pending.current=false;setBusy(false);}
  }
  let items:SaleItem[]=[];
  let priceIssue=false;
  try{if(customer&&cart.length)items=cart.map(row=>({product_id:row.product.id,name:row.product.name,quantity:row.quantity,unit_price:price(row.product)}));}
  catch{priceIssue=true;}
  const total=pdvTotal(items);
  const freightFee=delivery==='entrega'?Number(freight):0;
  const freightValid=delivery!=='entrega'||(freight.trim()!==''&&validSalePrice(freightFee));
  async function create(){
    if(pending.current||!customer||!createPreSale||!confirmed||!items.length||priceIssue||!freightValid)return;
    pending.current=true;setBusy(true);setError('');
    try{
      const created=await createPreSale({customer_id:customer.id,customer_name:customer.name,customer_type:customer.customer_type==='atacado'?'atacado':'varejo',items,total,freight_fee:freightFee,delivery_type:delivery,branch_id:branchId});
      setCart([]);setConfirmed(false);onCreated(created);
    }catch(e){setError(e instanceof Error?e.message:'Não foi possível criar a pré-venda. Confira pedidos em aberto antes de repetir.');}
    finally{pending.current=false;setBusy(false);}
  }
  return <div className="picking-quote">
    <h4>Consultar estoque</h4>
    {error&&<p role="alert">{error}</p>}
    <form className="picking-scan" onSubmit={search}><label>Nome, SKU ou código<input value={term} onChange={e=>setTerm(e.target.value)} maxLength={100} disabled={busy}/></label><button type="submit" className="btn-secondary" disabled={busy||term.trim().length<2}><PackageSearch size={15}/> Buscar</button></form>
    {searched&&!results.length&&<p>Nenhum produto nesta filial.</p>}
    {results.map(product=>{
      let chosen:number|null=null;try{chosen=price(product);}catch{/* Custom table missing; require data refresh. */}
      const amount=cart.find(row=>row.product.id===product.id)?.quantity??0;
      return <div className="picking-item" key={product.id}><div><strong>{product.name}</strong><small>{product.is_service?'Serviço':product.control_stock===false?'Sem controle de estoque':`${product.stock} disponível(is)`}</small><small>{customer?chosen===null?'Preço indisponível':money.format(chosen):`Varejo ${money.format(product.sale_price)} · Atacado ${money.format(product.wholesale_price>0?product.wholesale_price:product.sale_price)}`}</small></div>
        {customer&&createPreSale&&chosen!==null&&<button type="button" className="btn-secondary" disabled={busy||(!product.is_service&&product.control_stock!==false&&amount>=product.stock)} onClick={()=>change(product,amount+1)}>Adicionar</button>}
      </div>;
    })}
    {!customer&&<small>Vincule o cliente para montar uma pré-venda usando sua tabela de preços.</small>}
    {!!cart.length&&<><h4>Pré-venda</h4>{cart.map(row=><div className="picking-item" key={row.product.id}><strong>{row.product.name}</strong><div className="picking-count"><button className="btn-secondary" type="button" disabled={busy} onClick={()=>change(row.product,row.quantity-1)}>−</button><strong>{row.quantity}</strong><button className="btn-secondary" type="button" disabled={busy} onClick={()=>change(row.product,row.quantity+1)}>+</button></div></div>)}
      {priceIssue?<p role="alert">Tabela de preços indisponível. Atualize os dados.</p>:<strong>Produtos: {money.format(total)}</strong>}
      <label>Recebimento<select value={delivery} disabled={busy} onChange={e=>{setDelivery(e.target.value as DeliveryType);setConfirmed(false);}}><option value="retirada">Retirada</option><option value="entrega">Entrega</option></select></label>
      {delivery==='entrega'&&<label>Frete (R$)<input type="number" min="0" step="0.01" value={freight} disabled={busy} placeholder="Informe 0 se gratuito" onChange={e=>{setFreight(e.target.value);setConfirmed(false);}}/></label>}
      {freightValid&&!priceIssue&&<strong>Total: {money.format(total+freightFee)}</strong>}
      <small>Use apenas para pedidos reais autorizados. A pré-venda reserva estoque real; ainda não registra pagamento.</small>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> Confirmo a criação da pré-venda e a reserva de estoque.</label>
      <button type="button" className="module-submit-btn" disabled={busy||!confirmed||priceIssue||!items.length||!freightValid} onClick={()=>void create()}>{busy?'Aguarde...':'Criar pré-venda'}</button>
    </>}
  </div>;
}
