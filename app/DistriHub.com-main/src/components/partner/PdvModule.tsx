import { directReceiptEnabled, printSale, type ReceiptDetails } from '../../lib/salePrint';
import { SplitPaymentFields } from './SplitPaymentFields';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  Search, Trash2, ShoppingCart, Check, Printer, Camera,
  X, ClipboardList, Lock as LockIcon, ChevronUp, ChevronDown,
} from 'lucide-react';
import type { IScannerControls } from '@zxing/browser';
import type { DeliveryType, PartnerProduct, PartnerCustomer, PartnerSale, SalePayment, PartnerSalesperson, SalespersonRole, RmaRequest } from '../../types';
import { SalePriceInput } from './SalePriceInput';
import { money } from '../../utils';
import { draftPayments, emptySplitPaymentDraft, splitPaymentDraft, splitPaymentError, billedSaleError, pdvErrorMessage, pdvTotal, saleChargeTotal, validSalePrice, type CustomerCredit, customerPriceTable, productTablePrice, priceTableName, type CustomPriceList, type PriceTable } from '../../lib/pdv';
import { SessionDraftProvider, useSessionDraftScope, useSessionDraftState, clearConfirmedPdvDraft } from '../../hooks/useSessionDraft';
import { PdvCartBackupStore, type PdvCartBackup, type PdvDraftItem, type PdvCartLine, normalizeCartLines, cartProductQuantity, addCartUnit, splitCartUnit, saleItemsFromCart, recalculateCartLine } from '../../lib/pdv';

type ClientType = 'varejo' | 'atacado';

function BarcodeCameraDialog({ onDetected, onClose }: { onDetected: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const callbacksRef = useRef({ onDetected, onClose });
  callbacksRef.current = { onDetected, onClose };
  const [error, setError] = useState<string | null>(null);
  const scannerControlsRef = useRef<IScannerControls | null>(null);

  useEffect(() => {
    let cancelled = false;
    let controls: IScannerControls | null = null;

    async function startScanner() {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError('A leitura pela câmera exige uma conexão HTTPS e um navegador com suporte à câmera.');
        return;
      }

      try {
        const [{ BrowserMultiFormatReader }, { DecodeHintType }] = await Promise.all([
          import('@zxing/browser'), import('@zxing/library'),
        ]);
        if (cancelled || !videoRef.current) return;

        // Accuracy mode tries QR before 1D formats and spends more time on small labels.
        const hints = new Map([[DecodeHintType.TRY_HARDER, true]]);
        controls = await new BrowserMultiFormatReader(hints).decodeFromConstraints(
          { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
          videoRef.current,
          (result, _error, activeControls) => {
            if (!result || cancelled) return;
            cancelled = true;
            activeControls.stop();
            callbacksRef.current.onDetected(result.getText());
          },
        );

        if (cancelled) controls.stop();
        else {
          scannerControlsRef.current = controls;
          // This is an optional improvement: unsupported focus settings must not stop reading.
          try {
            const stream = videoRef.current?.srcObject;
            if (stream && 'getVideoTracks' in stream) {
              const track = (stream as MediaStream).getVideoTracks()[0];
              const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { focusMode?: string[] }) | undefined;
              if (capabilities?.focusMode?.includes('continuous')) {
                void track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {});
              }
            }
          } catch { /* Camera focus capability inspection is optional. */ }
        }
      } catch (cause) {
        if (cancelled) return;
        const name = cause && typeof cause === 'object' && 'name' in cause ? String(cause.name) : '';
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          setError('Permita o acesso à câmera nas configurações do navegador e tente novamente.');
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          setError('Não foi encontrada uma câmera disponível neste dispositivo.');
        } else if (name === 'NotReadableError') {
          setError('A câmera está em uso por outro aplicativo. Feche-o e tente novamente.');
        } else {
          setError('Não foi possível iniciar a câmera. Verifique a permissão e tente novamente.');
        }
      }
    }

    void startScanner();
    return () => {
      cancelled = true;
      scannerControlsRef.current?.stop();
      scannerControlsRef.current = null;
      controls?.stop();
    };
  }, []);

  return (
    <div className="modal-overlay" onClick={() => callbacksRef.current.onClose()}>
      <section className="modal-content pdv-camera-dialog" role="dialog" aria-modal="true" aria-labelledby="pdv-camera-title" onClick={event => event.stopPropagation()}>
        <div className="modal-header">
          <h3 id="pdv-camera-title">Ler código pela câmera</h3>
          <button type="button" className="modal-close" aria-label="Fechar leitor de câmera" onClick={() => callbacksRef.current.onClose()}><X size={18} /></button>
        </div>
        <video ref={videoRef} className="pdv-camera-video" autoPlay muted playsInline aria-label="Visualização da câmera para leitura do código de barras" />
        {error ? <p role="alert" className="otp-error-msg">{error}</p> : <p role="status">Aponte a câmera para o QR code ou código de barras. Mantenha o código inteiro visível, com boa luz, e afaste um pouco para focar.</p>}
      </section>
    </div>
  );
}

function CustomerSearchPicker({ id, customers, customerId, clientType, onSelect }: {
  id: string;
  customers: PartnerCustomer[];
  customerId: string;
  clientType: ClientType;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const selectedCustomer = customers.find((customer) => customer.id === customerId) ?? null;
  const selectedCustomerName = selectedCustomer?.name;

  useEffect(() => {
    if (selectedCustomerName) setQuery(selectedCustomerName);
    else if (!isOpen) setQuery('');
  }, [selectedCustomerName, isOpen]);

  const filteredCustomers = useMemo(() => {
    const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const term = normalize(query.trim());
    const digits = query.replace(/\D/g, '');
    if (!term) return [];
    return customers.filter((customer) => {
      if (customer.is_active === false || (customer.customer_type ?? 'varejo') !== clientType) return false;
      const contact = [customer.phone, customer.phone_commercial_1, customer.phone_commercial_2].filter(Boolean).join(' ');
      return normalize(customer.name).includes(term) || (digits.length > 0 && contact.replace(/\D/g, '').includes(digits));
    }).slice(0, 8);
  }, [customers, clientType, query]);

  function selectCustomer(customer: PartnerCustomer) {
    onSelect(customer.id);
    setQuery(customer.name);
    setIsOpen(false);
  }

  return (
    <div className="pdv-search-picker">
      <label htmlFor={id}>Cliente <kbd className="pdv-desktop-key">F3</kbd></label>
      <div className="pdv-search-control">
        <div className="pdv-search-input-row">
          <Search size={16} aria-hidden="true" />
          <input
            id={id}
            type="text"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            data-lpignore="true"
            data-1p-ignore="true"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isOpen && query.trim().length > 0}
            aria-controls={`${id}-results`}
            value={query}
            placeholder={`Buscar cliente ${clientType}...`}
            onFocus={() => setIsOpen(true)}
            onBlur={() => window.setTimeout(() => setIsOpen(false), 120)}
            onChange={(event) => {
              if (customerId) onSelect('');
              setQuery(event.target.value);
              setIsOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setIsOpen(false);
              if (event.key === 'Enter' && filteredCustomers.length === 1) {
                event.preventDefault();
                selectCustomer(filteredCustomers[0]);
              }
            }}
          />
          {customerId && (
            <button
              type="button"
              className="pdv-search-clear"
              aria-label="Limpar cliente e continuar sem cadastro"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onSelect('');
                setQuery('');
                setIsOpen(false);
              }}
            >
              <X size={15} />
            </button>
          )}
        </div>
        {isOpen && query.trim() && (
          <div id={`${id}-results`} className="pdv-search-results" role="listbox">
            {filteredCustomers.length > 0 ? filteredCustomers.map((customer) => (
              <button
                key={customer.id}
                type="button"
                role="option"
                aria-selected={customer.id === customerId}
                className="pdv-search-result"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectCustomer(customer)}
              >
                <span>{customer.name}</span>
                {customer.phone && <small>{customer.phone}</small>}
              </button>
            )) : (
              <div className="pdv-search-no-results">Nenhum cliente encontrado.</div>
            )}
          </div>
        )}
      </div>
      {!customerId && <small className="pdv-search-hint">Sem cliente selecionado: venda avulsa.</small>}
    </div>
  );
}

function SalespersonSearchPicker({ id, salespeople, salespersonId, onSelect }: {
  id: string;
  salespeople: PartnerSalesperson[];
  salespersonId: string;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const selectedSalesperson = salespeople.find((salesperson) => salesperson.id === salespersonId) ?? null;
  const selectedSalespersonName = selectedSalesperson?.name;

  useEffect(() => {
    if (selectedSalespersonName) setQuery(selectedSalespersonName);
    else if (!isOpen) setQuery('');
  }, [selectedSalespersonName, isOpen]);

  const filteredSalespeople = useMemo(() => {
    const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const term = normalize(query.trim());
    if (!term) return [];
    return salespeople.filter((salesperson) => normalize(`${salesperson.name} ${salesperson.email ?? ''}`).includes(term)).slice(0, 8);
  }, [salespeople, query]);

  function selectSalesperson(salesperson: PartnerSalesperson) {
    onSelect(salesperson.id);
    setQuery(salesperson.name);
    setIsOpen(false);
  }

  return (
    <div className="pdv-search-picker">
      <label htmlFor={id}>Vendedor responsável</label>
      <div className="pdv-search-control">
        <div className="pdv-search-input-row">
          <Search size={16} aria-hidden="true" />
          <input
            id={id}
            type="text"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            data-lpignore="true"
            data-1p-ignore="true"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isOpen && query.trim().length > 0}
            aria-controls={`${id}-results`}
            value={query}
            placeholder="Buscar colaborador..."
            onFocus={() => setIsOpen(true)}
            onBlur={() => window.setTimeout(() => setIsOpen(false), 120)}
            onChange={(event) => {
              if (salespersonId) onSelect('');
              setQuery(event.target.value);
              setIsOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setIsOpen(false);
              if (event.key === 'Enter' && filteredSalespeople.length === 1) {
                event.preventDefault();
                selectSalesperson(filteredSalespeople[0]);
              }
            }}
          />
          {salespersonId && (
            <button
              type="button"
              className="pdv-search-clear"
              aria-label="Limpar colaborador responsável"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onSelect('');
                setQuery('');
                setIsOpen(false);
              }}
            >
              <X size={15} />
            </button>
          )}
        </div>
        {isOpen && query.trim() && (
          <div id={`${id}-results`} className="pdv-search-results" role="listbox">
            {filteredSalespeople.length > 0 ? filteredSalespeople.map((salesperson) => (
              <button
                key={salesperson.id}
                type="button"
                role="option"
                aria-selected={salesperson.id === salespersonId}
                className="pdv-search-result"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectSalesperson(salesperson)}
              >
                <span>{salesperson.name}</span>
              </button>
            )) : (
              <div className="pdv-search-no-results">Nenhum colaborador encontrado.</div>
            )}
          </div>
        )}
      </div>
      {!salespersonId && <small className="pdv-search-hint">Sem atribuição de colaborador.</small>}
    </div>
  );
}

type Props = {
  cashContext?: { status: string; message: string; others: { id: string; operator_id: string | null; operator_name: string }[] };
  onOpenCash?: () => void;
  onOpenOrders?: () => void;
  onConfirmCashOperator?: (operatorId?: string | null) => void;
  canEditPrice: boolean;
  products: PartnerProduct[];
  priceLists?: readonly CustomPriceList[];
  customers: PartnerCustomer[];
  sales: PartnerSale[];
  credits: CustomerCredit[];
  rmaRequests?: RmaRequest[];
  hasPendingSale?: boolean;
  isActive?: boolean;
  connectivityInterrupted?: boolean;
  separateRepeatedProducts?: boolean;
  barcodeScannerEnabled?: boolean;
  cameraScannerEnabled?: boolean;
  preSaleToCheckout?: PartnerSale | null;
  onConsumePreSale?: () => void;
  onRequestPreSale?: (sale: PartnerSale) => void;
  salespeople: PartnerSalesperson[];
  activeSalespersonId?: string | null;
  activeBranchName: string;
  segment: string;
  selectedBranchId: string | null;
  currentRole: SalespersonRole;
  receiptDetails?: ReceiptDetails;
  onCreateSale: (sale: {
    customer_id: string | null;
    customer_name: string;
    items: { product_id: string; name: string; quantity: number; unit_price: number }[];
    total: number;
    freight_fee?: number;
    observations?: string | null;
    customer_type: ClientType;
    delivery_type: DeliveryType;
    imei?: string;
    serial_number?: string;
    payment_method?: string; payment_splits?: SalePayment[]; rma_credit_id?: string | null;
    salesperson_id?: string | null;
    draft_scope?: string; draft_backup_id?: string; branch_id?: string | null;
  }) => Promise<PartnerSale>;
  onCreatePreSale: (sale: {
    customer_id: string | null;
    customer_name: string;
    items: { product_id: string; name: string; quantity: number; unit_price: number }[];
    total: number;
    freight_fee?: number;
    observations?: string | null;
    customer_type: ClientType;
    delivery_type: DeliveryType;
    payment_method?: string | null;
    imei?: string;
    serial_number?: string;
    salesperson_id?: string | null;
    draft_scope?: string; draft_backup_id?: string; branch_id?: string | null;
  }) => Promise<PartnerSale | void>;
  onFinalizePreSale: (id: string, paymentMethod: string, paymentSplits?: SalePayment[], edits?: Parameters<Props['onCreateSale']>[0]) => Promise<void>;
  onUpdatePreSale?: (id: string, edits: Parameters<Props['onCreateSale']>[0]) => Promise<void>;
  onCancelSale: (id: string, operatorId?: string | null, operatorPin?: string | null) => Promise<void>;
  onDeleteSale: (id: string, operatorId?: string | null, operatorPin?: string | null) => Promise<void>;
};

const cashierRoles: SalespersonRole[] = ['administrador', 'gerente', 'caixa', 'vendedor'];
const PRODUCT_PAGE_SIZE = 30;

export function PdvModule({
  cashContext, onOpenCash, onOpenOrders, onConfirmCashOperator,
  products, customers, sales, credits, priceLists, rmaRequests = [], hasPendingSale, connectivityInterrupted, isActive = true, salespeople, segment, selectedBranchId,
  separateRepeatedProducts = false, barcodeScannerEnabled = true, cameraScannerEnabled = false,
  preSaleToCheckout, onConsumePreSale,
  activeSalespersonId, activeBranchName, receiptDetails, currentRole, canEditPrice, onCreateSale, onCreatePreSale, onFinalizePreSale, onUpdatePreSale,
}: Props) {
  const parentDraftScope = useSessionDraftScope();
  const legacyParentDraftScope = useSessionDraftScope(true);
  const contextKey = `${selectedBranchId ?? 'all'}`;
  const [checkoutPreSale, setCheckoutPreSale] = useState<PartnerSale | null>(null);
  const [saleNotice, setSaleNotice] = useState<PartnerSale | null>(null);
  useEffect(() => {
    if (!saleNotice) return;
    const timeout = window.setTimeout(() => setSaleNotice(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [saleNotice]);
  useEffect(() => { setSaleNotice(null); }, [selectedBranchId, activeSalespersonId, isActive]);
  const [savedRescueNotice, setSavedRescueNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!preSaleToCheckout) return;
    setSavedRescueNotice(null);
    setCheckoutPreSale(preSaleToCheckout);
  }, [preSaleToCheckout]);
  const moduleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = moduleRef.current;
    if (!element) return;
    const updateHeight = () => {
      const top = element.getBoundingClientRect().top;
      element.style.setProperty('--pdv-height', `${Math.max(420, window.innerHeight - top)}px`);
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    if (element.parentElement) observer.observe(element.parentElement);
    const toolbar = element.closest('.sidebar-main-inner')?.querySelector('.branch-toolbar');
    if (toolbar) observer.observe(toolbar);
    const cashContext = element.querySelector('.pdv-cash-context');
    if (cashContext) observer.observe(cashContext);
    window.addEventListener('resize', updateHeight);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateHeight);
    };
  }, []);

  const canCheckout = cashierRoles.includes(currentRole);

  return (
    <SessionDraftProvider
      key={`${parentDraftScope}:pdv:${contextKey}`}
      scope={`${parentDraftScope}:pdv:${contextKey}`}
      legacyScope={`${legacyParentDraftScope}:pdv:${contextKey}:${activeSalespersonId ?? 'owner'}`}
    >
    <div ref={moduleRef} className={`panel-module pdv-workspace pdv-workspace-checkout`}>
      <div className="pdv-heading-row" data-cash-status={cashContext?.status}>
        <div className="module-header">
          <span className="module-icon"><ShoppingCart size={20} /></span>
          <div>
            <h3>PDV</h3>
            <small className="pdv-branch-context">{activeBranchName}</small>
          </div>
        </div>

        <div className="pdv-subtabs">
          {cashContext && <div className="pdv-cash-context" role="status">
            <span>{cashContext.message}</span>
            {cashContext.status === 'authorize' && onConfirmCashOperator && <button type="button" className="rma-advance-btn" onClick={() => onConfirmCashOperator()}>Confirmar operador</button>}
            {cashContext.status === 'closed' && <>
              {onOpenCash && <button type="button" className="rma-advance-btn" onClick={onOpenCash}>Ir ao caixa</button>}
              {onConfirmCashOperator && cashContext.others.map(session => <button key={session.id} type="button" className="rma-advance-btn" onClick={() => onConfirmCashOperator(session.operator_id)}>Operar como {session.operator_name}</button>)}
            </>}
            {cashContext.status === 'error' && onOpenCash && <button type="button" className="rma-advance-btn" onClick={onOpenCash}>Conferir caixa</button>}
          </div>}
        </div>
      </div>

      {saleNotice && isActive && <div className="pdv-sale-toast" role="status" aria-live="polite" aria-atomic="true">
        <Check size={28} aria-hidden="true" />
        <div><strong>Venda finalizada com sucesso!</strong>
          <span>{saleNotice.sale_number ? 'Venda #' + saleNotice.sale_number + ' registrada. ' : ''}Pronto para uma nova venda.</span>
        </div>
        <button type="button" aria-label="Fechar confirmação da venda" onClick={() => setSaleNotice(null)}><X size={20}/></button>
      </div>}
      {savedRescueNotice && <p className="sent-message" role="status">{savedRescueNotice}</p>}
      {checkoutPreSale && (
        <SessionDraftProvider key={checkoutPreSale.id} scope={`${parentDraftScope}:pdv:${contextKey}:rescued:${checkoutPreSale.id}`}>
        <PdvCheckout
          priceLists={priceLists}
          connectivityInterrupted={connectivityInterrupted}
          onSaleConfirmed={setSaleNotice}
          rescuedSale={checkoutPreSale}
          products={products}
          customers={customers}
          credits={credits}
          rmaRequests={rmaRequests}
          salespeople={salespeople}
          activeSalespersonId={activeSalespersonId}
          segment={segment}
          selectedBranchId={selectedBranchId}
          canCheckout={canCheckout}
          canEditPrice={canEditPrice}
          hasPendingSale={hasPendingSale}
          isActive={isActive}
          separateRepeatedProducts={separateRepeatedProducts}
          barcodeScannerEnabled={barcodeScannerEnabled}
          cameraScannerEnabled={cameraScannerEnabled}
          receiptDetails={receiptDetails}
          onExitRescue={() => { setCheckoutPreSale(null); onConsumePreSale?.(); }}
          onSavePreSale={onUpdatePreSale ? async edits => {
            const current = sales.find(sale => sale.id === checkoutPreSale.id) ?? checkoutPreSale;
            if (current.status !== 'pre_venda' || current.branch_id !== selectedBranchId) throw new Error('Pré-venda indisponível nesta filial. Atualize os pedidos.');
            await onUpdatePreSale(current.id, edits);
          } : undefined}
          onPreSaleSaved={() => {
            setSavedRescueNotice('Pré-venda atualizada. O pedido continua em aberto, sem registrar pagamento.');
            setCheckoutPreSale(null); onConsumePreSale?.();
          }}
          onCreateSale={async (edits) => {
            const current = sales.find(sale => sale.id === checkoutPreSale.id) ?? checkoutPreSale;
            if (current.status !== 'pre_venda' || current.branch_id !== selectedBranchId) throw new Error('Pré-venda indisponível nesta filial. Atualize os pedidos.');
            await onFinalizePreSale(current.id, edits.payment_method || 'pix', edits.payment_splits, edits);
            return { ...current, ...edits, status: 'concluida', completed_at: new Date().toISOString(), payment_status: edits.payment_method === 'faturado' ? 'pendente' : 'pago' };
          }}
        />
        </SessionDraftProvider>
      )}
      {(
        <div className="pdv-checkout-slot" hidden={Boolean(checkoutPreSale)}>
        <PdvCheckout
          priceLists={priceLists}
          connectivityInterrupted={connectivityInterrupted}
          onSaleConfirmed={setSaleNotice}
          products={products}
          customers={customers}
          credits={credits}
          hasPendingSale={hasPendingSale}
          rmaRequests={rmaRequests}
          isActive={isActive && !checkoutPreSale}
          separateRepeatedProducts={separateRepeatedProducts}
          barcodeScannerEnabled={barcodeScannerEnabled}
          cameraScannerEnabled={cameraScannerEnabled}
          salespeople={salespeople}
          activeSalespersonId={activeSalespersonId}
          segment={segment}
          selectedBranchId={selectedBranchId}
          canCheckout={canCheckout}
          canEditPrice={canEditPrice}
          receiptDetails={receiptDetails}
          onCreateSale={onCreateSale}
          onCreatePreSale={onCreatePreSale}
          onOpenOrders={onOpenOrders}
        />
        </div>
      )}
    </div>
    </SessionDraftProvider>
  );
}

/* ============ PDV Checkout ============ */

function PdvCheckout({ products, customers, credits, priceLists = [], rmaRequests = [], hasPendingSale, connectivityInterrupted, isActive = true, separateRepeatedProducts = false, barcodeScannerEnabled = true, cameraScannerEnabled = false, salespeople, activeSalespersonId, selectedBranchId, canCheckout, canEditPrice, receiptDetails, onCreateSale, onCreatePreSale, onOpenOrders, rescuedSale, onExitRescue, onSavePreSale, onPreSaleSaved, onSaleConfirmed }: {
  onSaleConfirmed?: (sale: PartnerSale) => void;
  onCreatePreSale?: Props['onCreatePreSale'];
  onOpenOrders?: () => void;
  rescuedSale?: PartnerSale;
  onExitRescue?: () => void;
  onSavePreSale?: (edits: Parameters<Props['onCreateSale']>[0]) => Promise<void>;
  onPreSaleSaved?: () => void;
  products: PartnerProduct[];
  priceLists?: readonly CustomPriceList[];
  customers: PartnerCustomer[];
  credits: CustomerCredit[];
  rmaRequests?: RmaRequest[];
  canEditPrice: boolean;
  hasPendingSale?: boolean;
  isActive?: boolean;
  connectivityInterrupted?: boolean;
  separateRepeatedProducts?: boolean;
  barcodeScannerEnabled?: boolean;
  cameraScannerEnabled?: boolean;
  salespeople: PartnerSalesperson[];
  activeSalespersonId?: string | null;
  segment: string;
  selectedBranchId: string | null;
  canCheckout: boolean;
  receiptDetails?: ReceiptDetails;
  onCreateSale: Props['onCreateSale'];
}) {
  const draftScope = useSessionDraftScope();
  const [search, setSearch] = useSessionDraftState('checkout:product-search', '');
  const [visibleProductCount, setVisibleProductCount] = useState(PRODUCT_PAGE_SIZE);
  const searchBarId = useId();
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const cartSectionRef = useRef<HTMLElement>(null);
  const paymentSectionRef = useRef<HTMLDivElement>(null);
  const saleRightRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!isActive || !window.matchMedia('(min-width: 768px) and (pointer: fine)').matches ||
          event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
          event.defaultPrevented || document.querySelector('[role="dialog"], dialog[open]')) return;
      const right = saleRightRef.current;
      if (!right || !right.getClientRects().length) return;
      const selectors: Record<string, string> = {
        F3: '#pdv-customer-search', F4: '.pdv-payment-method-field select',
        F8: '.pdv-save-order-btn', F9: '[data-pdv-shortcut="print"]', F10: '[data-pdv-shortcut="finish"]',
      };
      if (event.key === 'F2') {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      const selector = selectors[event.key];
      if (!selector) return;
      const target = right.querySelector<HTMLElement>(selector);
      if (!target || !target.getClientRects().length || target.matches(':disabled')) return;
      event.preventDefault();
      // Transaction shortcuts focus the existing action; Enter confirms deliberately.
      target.focus();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [isActive]);

  function goToSaleSection(target: HTMLElement | null) {
    if (!target) return;
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
  }
  function closeMobileSearch() {
    setMobileSearchOpen(false);
    searchButtonRef.current?.focus({ preventScroll: true });
  }

  function openMobileSearch() {
    if (!canChangeCart()) return;
    // Commit the visible field before focusing it in the tap, so iOS can open the keyboard.
    flushSync(() => setMobileSearchOpen(true));
    goToSaleSection(searchInputRef.current);
  }

  const [cameraOpen, setCameraOpen] = useState(false);
  useEffect(() => {
    setVisibleProductCount(PRODUCT_PAGE_SIZE);
  }, [search, selectedBranchId]);
  const [storedCart, setCart] = useSessionDraftState<PdvDraftItem[]>('checkout:cart', rescuedSale?.items ?? []);
  const cart = useMemo(() => normalizeCartLines(storedCart), [storedCart]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [revealedCartItem, setRevealedCartItem] = useState<string | null>(null);
  const cartTouch = useRef<{ id: string; x: number; y: number } | null>(null);
  const reviewingSale = reviewOpen && cart.length > 0;
  useEffect(() => {
    if (!cart.length) setReviewOpen(false);
  }, [cart.length]);
  useEffect(() => {
    if (reviewingSale) goToSaleSection(paymentSectionRef.current);
  }, [reviewingSale]);
  const [initialBackupId] = useState(() => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  const [backupId] = useSessionDraftState('checkout:backup-id', initialBackupId);
  const [backups, setBackups] = useState<PdvCartBackup[]>([]);
  const [backupWarning, setBackupWarning] = useState<string | null>(null);
  const [browserOnline, setNetworkAvailable] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const networkAvailable = browserOnline && !connectivityInterrupted;
  const backupStore = useMemo(() => {
    if (rescuedSale || !selectedBranchId || draftScope === 'unscoped') return null;
    try { return window.localStorage ? new PdvCartBackupStore(window.localStorage, draftScope) : null; }
    catch { return null; }
  }, [draftScope, rescuedSale, selectedBranchId]);
  useEffect(() => {
    if (!window.addEventListener) return;
    const update = () => setNetworkAvailable(navigator.onLine);
    window.addEventListener('online', update); window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  useEffect(() => {
    if (rescuedSale || !selectedBranchId) return;
    try {
      if (!backupStore) throw new Error('Armazenamento indisponível');
      backupStore.save(backupId, cart);
      setBackups(backupStore.list().filter(backup => backup.id !== backupId).slice(0, 5));
    } catch {
      setBackupWarning('A cópia local do carrinho não pôde ser salva. Mantenha esta aba aberta até confirmar ou cancelar a operação.');
    }
  }, [backupStore, backupId, cart, rescuedSale, selectedBranchId]);
  const cartRef = useRef(cart);
  cartRef.current = cart;
  function updateCart(update: PdvDraftItem[] | ((previous: PdvCartLine[]) => PdvDraftItem[]), force = false) {
    if (!force && !canChangeCart()) return;
    const changed = typeof update === 'function' ? update(cartRef.current) : update;
    const next = normalizeCartLines(changed).map(recalculateCartLine);
    cartRef.current = next;
    setCart(next);
  }
  const previousBranchId = useRef(selectedBranchId);
  const [branchChangedWithCart, setBranchChangedWithCart] = useState(false);
  useEffect(() => {
    if (previousBranchId.current !== selectedBranchId && cart.length > 0) {
      setBranchChangedWithCart(true);
    }
    if (cart.length === 0) setBranchChangedWithCart(false);
    previousBranchId.current = selectedBranchId;
  }, [cart.length, selectedBranchId]);
  const cartHasWrongBranch = Boolean(selectedBranchId && cart.some((item) => {
    const product = products.find((candidate) => candidate.id === item.product_id);
    return !product || (product.branch_id != null && product.branch_id !== selectedBranchId);
  }));
  const [customerId, setCustomerId] = useSessionDraftState('checkout:customer-id', rescuedSale?.customer_id ?? '');
  const [customerName, setCustomerName] = useSessionDraftState('checkout:customer-name', rescuedSale?.customer_name ?? '');
  const [clientType, setClientType] = useSessionDraftState<ClientType>('checkout:client-type', rescuedSale?.customer_type ?? 'varejo');
  const [paymentMethod, setPaymentMethod] = useSessionDraftState('checkout:payment-method', rescuedSale?.payment_method || 'pix');
  const [paymentDraft, setPaymentDraft] = useSessionDraftState('checkout:split-payments', rescuedSale ? splitPaymentDraft(rescuedSale.payment_splits) : { ...emptySplitPaymentDraft });
  const [rmaCreditId, setRmaCreditId] = useSessionDraftState('checkout:rma-credit-id', '');
  const [rmaCreditAmount, setRmaCreditAmount] = useSessionDraftState('checkout:rma-credit-amount', '');
  const [observations, setObservations] = useSessionDraftState('checkout:observations', rescuedSale?.observations ?? '');
  const [observationsOpen, setObservationsOpen] = useState(false);
  const [deliveryType, setDeliveryType] = useSessionDraftState<DeliveryType>('checkout:delivery-type', rescuedSale?.delivery_type ?? 'balcao');
  const [freightFee, setFreightFee] = useSessionDraftState<number | string>('checkout:freight-fee', rescuedSale?.freight_fee ?? 0, undefined, value => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)));
  const freightAmount = freightFee === '' ? 0 : Number(freightFee);
  const [salespersonId, setSalespersonId] = useSessionDraftState('checkout:salesperson-id', rescuedSale?.salesperson_id ?? '');
  const [completed, setCompleted] = useState(false);
  const [orderSaved, setOrderSaved] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [isSavingPreSale, setIsSavingPreSale] = useState(false);
  const checkoutInFlight = useRef(false);
  const checkoutMounted = useRef(true);
  useEffect(() => { checkoutMounted.current = true; return () => { checkoutMounted.current = false; }; }, []);
  const activityRef = useRef({ isActive, hasPendingSale });
  activityRef.current = { isActive, hasPendingSale };
  const cartLocked = isCheckingOut || Boolean(hasPendingSale) || !isActive;
  function canChangeCart() {
    return !checkoutInFlight.current && !activityRef.current.hasPendingSale && activityRef.current.isActive
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
  }
  useEffect(() => {
    setCameraOpen(false);
  }, [isActive, hasPendingSale, isCheckingOut, cameraScannerEnabled, selectedBranchId]);
  useEffect(() => {
    setMobileSearchOpen(false);
  }, [isActive, selectedBranchId]);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const closeHiddenCamera = () => { if (document.visibilityState === 'hidden') setCameraOpen(false); };
    document.addEventListener('visibilitychange', closeHiddenCamera);
    return () => document.removeEventListener('visibilitychange', closeHiddenCamera);
  }, []);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [priceTable, setPriceTable] = useSessionDraftState<PriceTable>('checkout:price-table', customerPriceTable(customers.find(customer => customer.id === rescuedSale?.customer_id), rescuedSale?.customer_type ?? 'varejo'));
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [lastAddedId, setLastAddedId] = useState<string | null>(null);
  const lastClickRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });
  const addedTimeoutRef = useRef<number | null>(null);
  const noticeTimeoutRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (addedTimeoutRef.current !== null) window.clearTimeout(addedTimeoutRef.current);
    if (noticeTimeoutRef.current !== null) window.clearTimeout(noticeTimeoutRef.current);
  }, []);


  function getPriceForProduct(p: PartnerProduct, table: PriceTable): number { return productTablePrice(p, table, priceLists); }

  function handleClientTypeChange(type: ClientType) {
    if (!canChangeCart()) return;
    setRmaCreditId(''); setRmaCreditAmount('');
    setClientType(type);
    setPriceTable(type);
    setCustomerId('');
    setCustomerName('');
    updateCart((prev) => prev.map((item) => {
      const product = products.find((p) => p.id === item.product_id);
      if (!product) return item;
      return { ...item, unit_price: getPriceForProduct(product, type) };
    }));
  }

  function handleCustomerChange(id: string) {
    if (!canChangeCart()) return;
    const customer = customers.find(candidate => candidate.id === id);
    if (customer?.is_active === false) return;
    const type = customer ? customer.customer_type === 'atacado' ? 'atacado' : 'varejo' : clientType;
    const table = customerPriceTable(customer, type);
    try {
      const next = cart.map(item => {
        const product = products.find(product => product.id === item.product_id);
        return product ? { ...item, unit_price: getPriceForProduct(product, table) } : item;
      });
      setCustomerId(id); setCustomerName(customer?.name ?? ''); setClientType(type); setPriceTable(table);
      setRmaCreditId(''); setRmaCreditAmount('');
      updateCart(next);
    } catch (error) { setCheckoutError(pdvErrorMessage(error)); }
  }

  const filtered = useMemo(() => {
    const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const term = normalize(search.trim());
    return products.filter((p) => {
      // `products` já chega filtrado pela filial ativa (ou pela filial fixa do funcionário).
      // Aplica o filtro local apenas quando uma filial específica está selecionada,
      // mantendo a Visão Consolidada do proprietário funcional.
      if (selectedBranchId && p.branch_id !== selectedBranchId) return false;
      return normalize(p.name).includes(term) || normalize(p.sku ?? '').includes(term) || normalize(p.barcode ?? '').includes(term) || normalize(p.id) === term;
    });
  }, [products, search, selectedBranchId]);

  const total = pdvTotal(cart);
  const chargeTotal = saleChargeTotal({ total, freight_fee: freightAmount });
  const availableReturnCredits = rmaRequests.filter(rma => rma.customer_id === customerId && rma.branch_id === selectedBranchId && rma.status === 'credito_gerado' && rma.credit_used_amount != null && Number(rma.credit_amount) > Number(rma.credit_used_amount));
  const selectedReturnCredit = availableReturnCredits.find(rma => rma.id === rmaCreditId);
  const returnCreditBalance = selectedReturnCredit ? (Math.round(Number(selectedReturnCredit.credit_amount) * 100) - Math.round(Number(selectedReturnCredit.credit_used_amount) * 100)) / 100 : 0;
  const appliedReturnCredit = rmaCreditId ? Number(rmaCreditAmount.replace(',', '.')) : 0;
  const remainingCharge = (Math.round(chargeTotal * 100) - Math.round(appliedReturnCredit * 100)) / 100;
  const selectedCustomer = customers.find((customer) => customer.id === customerId) ?? null;
  const credit = credits.find(item => item.customer_id === customerId);
  const customerOpenCredit = Number(credit?.used ?? 0);
  const customerCreditAvailable = Number(credit?.available ?? 0);
  const billedSaleBlocked = paymentMethod === 'faturado' && Boolean(billedSaleError(credit, customerId || null, chargeTotal));

  function showSelectionNotice(message: string) {
    setSelectionNotice(message);
    if (noticeTimeoutRef.current !== null) window.clearTimeout(noticeTimeoutRef.current);
    noticeTimeoutRef.current = window.setTimeout(() => setSelectionNotice(null), 3500);
  }

  function handleCameraCode(code: string) {
    setCameraOpen(false);
    if (!canChangeCart()) return;
    const normalizedCode = code.trim().toLocaleLowerCase();
    const matches = products.filter((product) =>
      (!selectedBranchId || product.branch_id === selectedBranchId)
      && [product.barcode, product.sku, product.id].some(value => !!value?.trim() && value.trim().toLocaleLowerCase() === normalizedCode),
    );
    setSearch('');
    if (matches.length === 1) {
      addToCart(matches[0], true);
    } else if (matches.length > 1) {
      showSelectionNotice('Este código está vinculado a mais de um produto nesta filial. Corrija o código de barras ou SKU cadastrado.');
    } else {
      showSelectionNotice('Código não encontrado. Preencha o campo Código de barras no cadastro do produto.');
    }
  }

  function addToCart(product: PartnerProduct, fromScanner = false) {
    if (!canChangeCart()) return;
    // Ignora disparo duplicado do mesmo toque/clique (ex.: double-tap acidental no mobile).
    const now = Date.now();
    if (!fromScanner) {
      if (lastClickRef.current.id === product.id && now - lastClickRef.current.time < 350) return;
      lastClickRef.current = { id: product.id, time: now };
    }

    if (!product.is_service && product.control_stock !== false) {
      const inCart = cartProductQuantity(cartRef.current, product.id);
      const limit = stockLimit(product);
      if (limit <= 0) {
        showSelectionNotice(`"${product.name}" está sem estoque nesta filial.`);
        return;
      }
      if (inCart + 1 > limit) {
        showSelectionNotice(`Estoque insuficiente: apenas ${limit} un. de "${product.name}" disponíveis.`);
        return;
      }
    }

    let price: number;
    try { price = getPriceForProduct(product, priceTable); } catch (error) { setCheckoutError(pdvErrorMessage(error)); return; }
    updateCart(prev => addCartUnit(prev, { product_id: product.id, name: product.name, unit_price: price }, separateRepeatedProducts && canEditPrice && !fromScanner));
    setCompleted(false);
    setCheckoutError(null);
    setSelectionNotice(null);
    setLastAddedId(product.id);
    setSearch('');
    if (mobileSearchOpen && !fromScanner) closeMobileSearch();
    else searchInputRef.current?.focus();
    if (addedTimeoutRef.current !== null) window.clearTimeout(addedTimeoutRef.current);
    addedTimeoutRef.current = window.setTimeout(() => setLastAddedId(null), 1200);
  }

  function stockLimit(product: PartnerProduct) {
    // Stock is already net of the rescued pre-sale's reservation.
    return product.stock + (rescuedSale?.status === 'pre_venda' ? cartProductQuantity(rescuedSale.items, product.id) : 0);
  }

  function changeQty(rowId: string, delta: number) {
    if (!canChangeCart()) return;
    const line = cartRef.current.find(item => item.row_id === rowId);
    if (!line) return;
    if (delta > 0) {
      const product = products.find(p => p.id === line.product_id);
      const inCart = cartProductQuantity(cartRef.current, line.product_id);
      if (product && !product.is_service && product.control_stock !== false && inCart + delta > stockLimit(product)) {
        showSelectionNotice(`Estoque insuficiente: apenas ${stockLimit(product)} un. de "${product.name}" disponíveis.`);
        return;
      }
    }
    updateCart(prev => prev.flatMap(item => {
      if (item.row_id !== rowId) return [item];
      const quantity = item.quantity + delta;
      return quantity > 0 ? [{ ...item, quantity }] : [];
    }));
  }

  function splitPrice(rowId: string) {
    if (!canEditPrice || !canChangeCart()) return;
    const result = splitCartUnit(cartRef.current, rowId);
    if (!result.splitRowId) return;
    setRevealedCartItem(null);
    flushSync(() => updateCart(result.items));
    const input = cartSectionRef.current?.querySelector<HTMLInputElement>(`[data-cart-line="${result.splitRowId}"] .pdv-sale-price-input`);
    input?.focus();
    input?.select();
  }

  function removeFromCart(rowId: string) {
    if (!canChangeCart()) return;
    updateCart(prev => prev.filter(item => item.row_id !== rowId));
  }

  async function handleSavePreSale() {
    if (connectivityInterrupted || (typeof navigator !== 'undefined' && navigator.onLine === false)) { setCheckoutError('Sem internet. Reconecte antes de salvar a pré-venda.'); return; }
    if (!rescuedSale || !onSavePreSale || !canCheckout || !canChangeCart() || !cartRef.current.length || cartHasWrongBranch) return;
    if (!selectedBranchId || selectedBranchId !== rescuedSale.branch_id) { setCheckoutError('Selecione a filial original da pré-venda para salvar.'); return; }
    if (!validSalePrice(freightAmount) || cartRef.current.some(item => !validSalePrice(item.unit_price))) { setCheckoutError('Informe preços e frete válidos com até duas casas decimais.'); return; }
    const customer = customers.find(candidate => candidate.id === customerId);
    if (customer?.is_active === false) { setCheckoutError('Cliente inativo. Selecione outro cliente.'); return; }
    checkoutInFlight.current = true; setIsCheckingOut(true); setIsSavingPreSale(true); setCheckoutError(null); setCameraOpen(false);
    try {
      await onSavePreSale({ customer_id: customerId || null, customer_name: customerName || customer?.name || (clientType === 'atacado' ? 'Cliente Atacado' : 'Cliente Varejo'),
        items: saleItemsFromCart(cartRef.current), total: pdvTotal(cartRef.current), freight_fee: freightAmount,
        customer_type: clientType, delivery_type: deliveryType, payment_method: paymentMethod,
        observations: observations.trim() || null,
        salesperson_id: salespersonId || null, branch_id: selectedBranchId });
      clearConfirmedPdvDraft(draftScope, 'checkout');
      if (checkoutMounted.current) onPreSaleSaved?.();
    } catch (error) { if (checkoutMounted.current) setCheckoutError(pdvErrorMessage(error)); }
    finally { checkoutInFlight.current = false; if (checkoutMounted.current) { setIsCheckingOut(false); setIsSavingPreSale(false); } }
  }

  async function handleSaveOrder() {
    if (connectivityInterrupted || (typeof navigator !== 'undefined' && navigator.onLine === false)) { setCheckoutError('Sem internet. O carrinho permanece neste aparelho; o pedido ainda não foi salvo no servidor.'); return; }
    if (rescuedSale || !onCreatePreSale || !canCheckout || !canChangeCart() || !cartRef.current.length || cartHasWrongBranch) return;
    if (!selectedBranchId) { alert('Selecione uma filial antes de salvar o pedido.'); return; }
    if (!validSalePrice(freightAmount) || cartRef.current.some(item => !validSalePrice(item.unit_price))) { setCheckoutError('Informe preços e frete válidos com até duas casas decimais.'); return; }
    const customer = customers.find(candidate => candidate.id === customerId);
    if (customer?.is_active === false) { setCheckoutError('Cliente inativo. Selecione outro cliente.'); return; }
    checkoutInFlight.current = true; setIsCheckingOut(true); setIsSavingPreSale(true); setCheckoutError(null); setCameraOpen(false);
    try {
      await onCreatePreSale({
        draft_scope: draftScope,
        draft_backup_id: backupId,
        payment_method: paymentMethod === 'misto' ? null : paymentMethod,
        customer_id: customerId || null,
        customer_name: customerName || customer?.name || (clientType === 'atacado' ? 'Cliente Atacado' : 'Cliente Varejo'),
        items: saleItemsFromCart(cartRef.current), total: pdvTotal(cartRef.current), freight_fee: freightAmount,
        customer_type: clientType, delivery_type: deliveryType,
        observations: observations.trim() || null,
        salesperson_id: salespersonId || null, branch_id: selectedBranchId,
      });
      updateCart([], true); setObservations(''); setFreightFee(0); setCustomerId(''); setCustomerName(''); setSalespersonId('');
      setClientType('varejo'); setPriceTable('varejo'); setPaymentMethod('pix');
      setPaymentDraft({ ...emptySplitPaymentDraft }); setRmaCreditId(''); setRmaCreditAmount('');
      setDeliveryType('balcao'); setSearch(''); setVisibleProductCount(PRODUCT_PAGE_SIZE);
      setSelectionNotice(null); setLastAddedId(null);
      if (checkoutMounted.current) { setOrderSaved(true); onOpenOrders?.(); }
    } catch (error) { if (checkoutMounted.current) setCheckoutError(pdvErrorMessage(error)); }
    finally { checkoutInFlight.current = false; if (checkoutMounted.current) { setIsCheckingOut(false); setIsSavingPreSale(false); } }
  }

  async function handleCheckout(shouldPrint = false) {
    if (connectivityInterrupted || (typeof navigator !== 'undefined' && navigator.onLine === false)) { setCheckoutError('Sem internet. Reconecte para confirmar a venda; o carrinho foi mantido.'); return; }
    if (cartRef.current.length === 0 || !canChangeCart()) return;
    const checkoutCart = cartRef.current;
    const checkoutTotal = pdvTotal(checkoutCart);
    const checkoutChargeTotal = saleChargeTotal({ total: checkoutTotal, freight_fee: freightAmount });
    if (!validSalePrice(freightAmount) || checkoutCart.some(item => !validSalePrice(item.unit_price))) {
      setCheckoutError('Informe preços e frete válidos com até duas casas decimais.');
      return;
    }
    if (!selectedBranchId) {
      alert('Selecione uma filial antes de finalizar a venda.');
      return;
    }
    const customer = customers.find((c) => c.id === customerId);
    if (customer?.is_active === false) { setCheckoutError('Cliente inativo. Selecione outro cliente.'); return; }
    if (paymentMethod === 'faturado') {
      const message = billedSaleError(credit, customerId || null, checkoutChargeTotal);
      if (message) { setCheckoutError(message); return; }
    }
    if (rmaCreditId && (rescuedSale || !selectedReturnCredit || !validSalePrice(appliedReturnCredit) || appliedReturnCredit <= 0 || appliedReturnCredit > Math.min(returnCreditBalance, checkoutChargeTotal) || paymentMethod === 'faturado')) {
      setCheckoutError('Confira o crédito de devolução e o valor a usar. A diferença deve ser paga em dinheiro, PIX ou cartão.'); return;
    }
    const parts: SalePayment[] = rmaCreditId
      ? [{ method: 'credito_rma', amount: appliedReturnCredit }, ...(remainingCharge === 0 ? [] : paymentMethod === 'misto' ? draftPayments(paymentDraft) : [{ method: paymentMethod as SalePayment['method'], amount: remainingCharge }])]
      : paymentMethod === 'misto' ? draftPayments(paymentDraft) : [];
    const validation = paymentMethod === 'misto' || rmaCreditId ? splitPaymentError(checkoutChargeTotal, parts) : null;
    if (validation) { setCheckoutError(validation); return; }
    const fallbackName = clientType === 'atacado' ? 'Cliente Atacado' : 'Cliente Varejo';
    const printWindow = shouldPrint && !directReceiptEnabled?.() ? window.open('', '_blank', 'width=440,height=700') : null;
    if (printWindow) printWindow.document.body.textContent = 'Aguardando confirmação da venda...';
    checkoutInFlight.current = true;
    setIsCheckingOut(true);
    setCameraOpen(false);
    setCheckoutError(null);
    try {
      const confirmedSale = await onCreateSale({
        draft_scope: draftScope,
        draft_backup_id: backupId,
        customer_id: customerId || null,
        customer_name: customerName || customer?.name || fallbackName,
        items: saleItemsFromCart(checkoutCart),
        total: checkoutTotal,
        freight_fee: freightAmount,
        customer_type: clientType,
        observations: observations.trim() || null,
        delivery_type: deliveryType,
        payment_method: rmaCreditId ? 'misto' : paymentMethod,
        rma_credit_id: rmaCreditId || null,
        payment_splits: parts,
        salesperson_id: salespersonId || null,
        branch_id: selectedBranchId,
      });
      updateCart([], true); setObservations(''); setFreightFee(0); setCustomerId(''); setCustomerName(''); setSalespersonId('');
      setCompleted(true);
      onSaleConfirmed?.(confirmedSale);
      setClientType('varejo');
      setPriceTable('varejo');
      setPaymentMethod('pix');
      setPaymentDraft({ ...emptySplitPaymentDraft });
      setRmaCreditId(''); setRmaCreditAmount('');
      setDeliveryType('balcao');
      setSearch('');
      setVisibleProductCount(PRODUCT_PAGE_SIZE);
      setSelectionNotice(null);
      setLastAddedId(null);
      let printFailed = false;
      if (shouldPrint) {
        try {
          if (!directReceiptEnabled?.() && (!printWindow || printWindow.closed)) throw new Error('Permita pop-ups no navegador e reimprima pelo Histórico.');
          await printSale(confirmedSale, 'receipt', {
            ...receiptDetails,
            customer: customers.find(c => c.id === confirmedSale.customer_id),
            salespersonName: salespeople.find(person => person.id === confirmedSale.salesperson_id)?.name,
          }, printWindow ?? undefined);
        } catch (error) {
          printFailed = true;
          printWindow?.close();
          setCheckoutError('Venda finalizada. ' + (error instanceof Error ? error.message : 'Não foi possível imprimir. Reimprima pelo Histórico.'));
        }
      }
      if (rescuedSale && !printFailed) onExitRescue?.();
    } catch (error) {
      printWindow?.close();
      setCheckoutError(pdvErrorMessage(error));
    } finally {
      checkoutInFlight.current = false;
      setIsCheckingOut(false);
    }
  }

  return (
    <>
      {rescuedSale && <div className="pdv-cash-context" role="status">
        <span>Editando pré-venda {rescuedSale.sale_number || ''}. Salve as alterações para manter o pedido em aberto ou finalize a venda.</span>
        <button type="button" className="rma-advance-btn" disabled={isCheckingOut || hasPendingSale} onClick={onExitRescue}>Voltar ao PDV</button>
      </div>}
      {cameraOpen && cameraScannerEnabled && !cartLocked && (
        <BarcodeCameraDialog onDetected={handleCameraCode} onClose={() => setCameraOpen(false)} />
      )}
      {!networkAvailable && <div role="status" className="pdv-continuity-notice">
        <strong>Conexão indisponível — venda ainda não confirmada</strong>
        <p>Você pode organizar o carrinho com os produtos já carregados. Estoque, preços e crédito podem estar desatualizados. Reconecte antes de salvar ou finalizar.</p>
      </div>}
      {backupWarning && <p role="alert" className="pdv-continuity-notice">{backupWarning}</p>}
      {!cart.length && !hasPendingSale && !rescuedSale && backups.length > 0 && <div className="pdv-continuity-notice">
        <strong>Há carrinhos não concluídos neste aparelho</strong>
        <p>Recupere somente o atendimento que deseja continuar. Confira cliente, pagamento, preços e estoque antes de finalizar. A cópia local expira após 24 horas; ela não é uma venda registrada.</p>
        {backups.map(backup => <div key={backup.id} className="pdv-backup-actions">
          <span>{backup.items.reduce((sum, item) => sum + item.quantity, 0)} itens · {new Date(backup.savedAt).toLocaleString('pt-BR')}</span>
          <button type="button" className="module-cancel-btn" disabled={cartLocked} onClick={() => {
            if (!canChangeCart() || !backupStore) return;
            try {
              const current = backupStore.read(backup.id);
              if (!current) throw new Error('Cópia expirada ou indisponível.');
              backupStore.save(backupId, current.items);
              backupStore.remove(backup.id);
              updateCart(current.items);
              setBackups(previous => previous.filter(item => item.id !== backup.id));
              setSelectionNotice('Carrinho recuperado. Confira cliente, pagamento e os valores antes de finalizar.');
            } catch { setBackupWarning('Não foi possível recuperar essa cópia local. Mantenha a aba aberta e confira o armazenamento do navegador.'); }
          }}>Recuperar carrinho</button>
          <button type="button" className="module-cancel-btn" disabled={cartLocked} onClick={() => {
            try { backupStore?.remove(backup.id); setBackups(previous => previous.filter(item => item.id !== backup.id)); }
            catch { setBackupWarning('Não foi possível descartar essa cópia local.'); }
          }}>Descartar cópia</button>
        </div>)}
      </div>}
      <fieldset disabled={cartLocked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div className="pdv-layout pdv-checkout-layout" data-mobile-review={reviewingSale} data-mobile-search={mobileSearchOpen} data-empty-cart={cart.length === 0}>
        <div className="pdv-left">
          <div className="pdv-search-bar" id={searchBarId}>
            <Search size={18} />
            <input
  type="search"
  ref={searchInputRef}
  disabled={cartLocked}
  name="new-product-search"
  autoComplete="new-password"
  autoCorrect="off"
  autoCapitalize="none"
  spellCheck={false}
  data-lpignore="true"
  data-1p-ignore="true"
  value={search}
  onChange={(e) => { lastClickRef.current = { id: '', time: 0 }; setSearch(e.target.value); }}
  onKeyDown={(event) => {
    if (event.key === 'Escape' && mobileSearchOpen) {
      event.preventDefault();
      closeMobileSearch();
      return;
    }
    if (event.key !== 'Enter' || !search.trim()) return;
    event.preventDefault();
    if (!barcodeScannerEnabled || !canChangeCart()) return;
    const code = search.trim().toLocaleLowerCase();
    const matches = filtered.filter((product) => [product.barcode, product.sku, product.id].some(value => !!value?.trim() && value.trim().toLocaleLowerCase() === code));
    if (matches.length === 1) {
      addToCart(matches[0], true);
    } else if (matches.length > 1) {
      showSelectionNotice('Este código está vinculado a mais de um produto nesta filial. Corrija o código de barras ou SKU cadastrado.');
    } else {
      showSelectionNotice('Código não encontrado. Preencha o campo Código de barras no cadastro do produto.');
    }
  }}
  placeholder="Buscar por nome, SKU ou código de barras..."
  aria-label="Buscar produto por nome, SKU ou código de barras"
/>
            <button type="button" className="pdv-mobile-close-search" aria-label="Fechar busca" onClick={closeMobileSearch}>
              <X size={19} aria-hidden="true" />
            </button>
            {cameraScannerEnabled && (
              <button type="button" className="pdv-camera-button" aria-label="Ler código pela câmera" disabled={cartLocked} onClick={() => { if (canChangeCart()) setCameraOpen(true); }}>
                <Camera size={18} />
              </button>
            )}
          </div>

          {selectionNotice && (
            <p className="pdv-selection-notice" role="alert">{selectionNotice}</p>
          )}

          {!search.trim() && <p className="pdv-search-hint pdv-product-search-hint">Pesquise pelo nome, SKU ou código de barras para ver os produtos.</p>}
          <div className="pdv-product-search-results" aria-label="Resultados da pesquisa" hidden={!search.trim()}>
          <div className="pdv-product-grid">
            {filtered.length === 0 ? (
              <p className="empty-row">
                {search.trim() ? `Nenhum produto encontrado para "${search.trim()}".` : 'Nenhum produto disponível nesta filial.'}
              </p>
            ) : (
              filtered.slice(0, visibleProductCount).map((p) => {
                const tracksStock = !p.is_service && p.control_stock !== false;
                const outOfStock = tracksStock && stockLimit(p) <= 0;
                const lowStock = tracksStock && p.stock > 0 && p.stock <= (p.min_stock ?? 0);
                const availableStockLabel = lowStock ? `${p.stock} un. · Estoque baixo` : `${p.stock} un. em estoque`;
                const inCartQty = cartProductQuantity(cart, p.id);
                const justAdded = lastAddedId === p.id;
                let displayPrice: string;
                try { displayPrice = money.format(getPriceForProduct(p, priceTable)); }
                catch { displayPrice = priceTable === 'premium' ? 'Premium não configurado' : 'Preço indisponível'; }
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`pdv-product-card${justAdded ? ' added' : ''}`}
                    onClick={() => addToCart(p)}
                    disabled={outOfStock || cartLocked}
                  >
                    <strong>{p.name}</strong>
                    {p.sku && <small>SKU: {p.sku}</small>}
                    <span>{displayPrice}</span>
                    {tracksStock && (
                      <small className={`pdv-stock${outOfStock ? ' out' : lowStock ? ' low' : ''}`}>
                        {outOfStock ? 'Sem estoque' : availableStockLabel}
                      </small>
                    )}
                    {justAdded && (
                      <em className="pdv-added-tag"><Check size={12} /> Adicionado ao carrinho</em>
                    )}
                    {!justAdded && inCartQty > 0 && (
                      <em className="pdv-in-cart-tag">{inCartQty} no carrinho</em>
                    )}
                  </button>
                );
              })
            )}
          </div>
          {filtered.length > visibleProductCount && (
            <button
              type="button"
              className="module-action-btn"
              onClick={() => setVisibleProductCount((count) => count + PRODUCT_PAGE_SIZE)}
            >
              Carregar mais ({Math.min(visibleProductCount, filtered.length)} de {filtered.length})
            </button>
          )}
          </div>
        </div>
        <div ref={saleRightRef} className="pdv-right" role="region" aria-label="Opções da venda">
          <section ref={cartSectionRef} tabIndex={-1} className="pdv-cart-main" aria-label="Carrinho">
          <div className="pdv-cart-header">
            <h4>Carrinho · {cart.reduce((count, item) => count + item.quantity, 0)} {cart.reduce((count, item) => count + item.quantity, 0) === 1 ? 'item' : 'itens'}</h4>
            {cart.length > 0 && (
              <button className="rma-advance-btn danger" onClick={() => updateCart([])}>
                <X size={14} /> Limpar
              </button>
            )}
          </div>

          <div className={`pdv-cart-table-wrap${cart.length >= 6 ? ' pdv-cart-table-scrollable' : ''}`}>
          <table className="rma-table pdv-cart-table">
            <thead><tr><th>Produto</th><th>Quantidade</th><th>Preço</th><th>Subtotal</th><th>Remover</th></tr></thead>
            <tbody>
            {cart.length === 0 ? (
              <tr><td colSpan={5} className="empty-row">Carrinho vazio. Toque em um produto para começar.</td></tr>
            ) : (
              cart.map((item) => (
                <tr key={item.row_id} data-cart-line={item.row_id} data-cart-revealed={revealedCartItem === item.row_id}
                  onTouchStart={event => {
                    cartTouch.current = null;
                    if (cartLocked || !window.matchMedia('(width < 768px)').matches || (event.target as Element).closest('button, input')) return;
                    const touch = event.touches[0];
                    if (event.touches.length === 1 && touch) cartTouch.current = { id: item.row_id, x: touch.clientX, y: touch.clientY };
                  }}
                  onTouchCancel={() => { cartTouch.current = null; }}
                  onTouchEnd={event => {
                    const start = cartTouch.current;
                    cartTouch.current = null;
                    const touch = event.changedTouches[0];
                    if (!start || !touch || start.id !== item.row_id || cartLocked) return;
                    const dx = touch.clientX - start.x;
                    const dy = touch.clientY - start.y;
                    if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
                    setRevealedCartItem(dx < 0 ? item.row_id : null);
                  }}>
                  <td data-label="Produto">
                    <strong title={item.name}>{item.name}</strong>
                    {canEditPrice && item.quantity > 1 && <button type="button" className="pdv-split-price" disabled={cartLocked}
                      aria-label={`Separar uma unidade de ${item.name} para outro preço`}
                      title="Separar uma unidade para outro preço" onClick={() => splitPrice(item.row_id)}>Separar 1 un.</button>}
                  </td>
                  <td data-label="Quantidade"><div className="pdv-item-controls">
                    <button type="button" className="pdv-quantity-down" aria-label={`Diminuir quantidade de ${item.name}`}
                      disabled={cartLocked} onClick={() => changeQty(item.row_id, -1)}>
                      <span className="pdv-quantity-desktop" aria-hidden="true">−</span>
                      <ChevronDown className="pdv-quantity-arrow" size={19} aria-hidden="true" />
                    </button>
                    <b>{item.quantity}</b>
                    <button type="button" className="pdv-quantity-up" aria-label={`Aumentar quantidade de ${item.name}`}
                      disabled={cartLocked} onClick={() => changeQty(item.row_id, 1)}>
                      <span className="pdv-quantity-desktop" aria-hidden="true">+</span>
                      <ChevronUp className="pdv-quantity-arrow" size={19} aria-hidden="true" />
                    </button>
                  </div></td>
                  <td data-label="Preço unitário">{canEditPrice ? <SalePriceInput value={item.unit_price} name={item.name} disabled={isCheckingOut || hasPendingSale} onChange={value => updateCart(previous => previous.map(row => row.row_id === item.row_id ? { ...row, unit_price: value } : row))} /> : money.format(item.unit_price)}</td>
                  <td data-label="Subtotal">{money.format(item.unit_price * item.quantity)}</td>
                  <td className="pdv-cart-remove-cell"><button className="pdv-remove" disabled={cartLocked} aria-label={`Remover ${item.name}`} onClick={() => { setRevealedCartItem(null); removeFromCart(item.row_id); }}><Trash2 size={16} /></button></td>
                </tr>
              ))
            )}
            </tbody>
          </table>
          </div>
          </section>
          <div ref={paymentSectionRef} tabIndex={-1} className="pdv-sale-scroll" role="region" aria-label="Pagamento e entrega">
          {branchChangedWithCart && cart.length > 0 && (
            <div className="pdv-restricted-checkout" role="alert">
              <LockIcon size={16} />
              <span>A filial foi alterada e o carrinho foi mantido. Confira os produtos antes de finalizar.</span>
              <button type="button" className="rma-advance-btn" onClick={() => updateCart([])}>Esvaziar carrinho</button>
            </div>
          )}
          {cartHasWrongBranch && (
            <p className="otp-error-msg" role="alert">O carrinho contém produtos de outra filial. Remova os itens incompatíveis ou esvazie o carrinho.</p>
          )}

            <>
              <div className="pdv-form">
                <div className="pdv-form-section pdv-customer-section">
                  <div className="pdv-customer-fields">
                    <label className="pdv-review-client-type">
                      Tipo de cliente
                      <select aria-label="Tabela de preços da venda" value={clientType} onChange={event => handleClientTypeChange(event.target.value as ClientType)}>
                        <option value="varejo">Varejo</option>
                        <option value="atacado">Atacado</option>
                      </select>
                    </label>
                    <CustomerSearchPicker
                      key={`sale-${clientType}`}
                      id="pdv-customer-search"
                      customers={customers}
                      customerId={customerId}
                      clientType={clientType}
                      onSelect={handleCustomerChange}
                    />
                  </div>
                  {customerId && <small>Tabela aplicada: {priceTableName(priceTable, priceLists)}</small>}
                </div>
                <div className="pdv-form-section pdv-payment-section">
                  <div className="form-row">
                    <label className="pdv-payment-method-field">
                      <span>Forma de Pagamento <kbd className="pdv-desktop-key">F4</kbd></span>
                      <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} disabled={!canCheckout}>
                        <option value="pix">PIX</option>
                        <option value="cartao_credito">Cartão de crédito</option>
                        <option value="cartao_debito">Cartão de débito</option>
                        {paymentMethod === 'cartao' && <option value="cartao">Cartão (tipo não informado)</option>}
                        <option value="dinheiro">Dinheiro</option>
                        <option value="faturado">Faturado B2B</option>
                        <option value="misto">Pagamento dividido</option>
                      </select>
                    </label>
                    {!activeSalespersonId && (
                      <SalespersonSearchPicker
                        id="pdv-salesperson-search"
                        salespeople={salespeople}
                        salespersonId={salespersonId}
                        onSelect={setSalespersonId}
                      />
                    )}
                  </div>
                </div>
                <div className="pdv-form-section pdv-delivery-section">
                  <label className="pdv-delivery-type-field">
                    Tipo de atendimento
                    <select aria-label="Tipo de atendimento da venda" value={deliveryType} onChange={event => setDeliveryType(event.target.value as DeliveryType)}>
                      <option value="balcao">Balcão</option>
                      <option value="entrega">Entrega</option>
                      <option value="retirada">Retirada</option>
                    </select>
                  </label>
                  {deliveryType === 'entrega' && (
                    <label title="Frete terceirizado recebido para repasse ao entregador; não compõe o faturamento.">Frete (R$)
                      <input type="number" min="0" max="99999999.99" step="0.01" inputMode="decimal" aria-label="Frete terceirizado" aria-invalid={!validSalePrice(freightAmount)} value={freightFee} onChange={event => setFreightFee(event.target.value)} />
                    </label>
                  )}
                </div>
              </div>
              <div className="pdv-observation-disclosure" data-expanded={observationsOpen || Boolean(observations)}>
                <button type="button" className="pdv-observation-toggle" aria-expanded={observationsOpen || Boolean(observations)}
                  onClick={() => setObservationsOpen(value => !value)} disabled={Boolean(observations)}>
                  {observationsOpen || observations ? 'Observação da venda' : '+ Adicionar observação'}
                </button>
                <label className="pdv-observations">
                  Observação da venda (opcional)
                  <textarea rows={2} maxLength={1000} value={observations} onChange={event => setObservations(event.target.value)} />
                </label>
              </div>
              {!rescuedSale && customerId && <section className="b2b-credit-summary" aria-label="Crédito de devolução na compra">
                <strong>Crédito de devolução</strong>
                <label>Saldo do cliente<select aria-label="Crédito RMA para a compra" value={rmaCreditId} disabled={cartLocked || !canCheckout} onChange={event => {
                  if (!canChangeCart()) return;
                  const selected = availableReturnCredits.find(rma => rma.id === event.target.value);
                  setRmaCreditId(event.target.value);
                  if (selected && paymentMethod === 'faturado') setPaymentMethod('pix');
                  setRmaCreditAmount(selected ? String(Math.min(chargeTotal, Number(selected.credit_amount) - Number(selected.credit_used_amount))) : '');
                }}><option value="">Não usar crédito</option>{availableReturnCredits.map(rma => <option key={rma.id} value={rma.id}>{rma.product_name} — {money.format(Number(rma.credit_amount) - Number(rma.credit_used_amount))}</option>)}</select></label>
                {!availableReturnCredits.length && <small>Nenhum crédito de devolução disponível para este cliente nesta filial.</small>}
                {rmaCreditId && <><label>Valor a usar (R$)<input aria-label="Valor do crédito RMA na compra" inputMode="decimal" value={rmaCreditAmount} disabled={cartLocked || !canCheckout} onChange={event => { if (canChangeCart()) setRmaCreditAmount(event.target.value); }} /></label>
                  <span>Saldo disponível: {money.format(returnCreditBalance)}</span><strong>Restante a pagar: {Number.isFinite(remainingCharge) ? money.format(Math.max(0, remainingCharge)) : 'Confira o valor'}</strong>
                  <small>A forma de pagamento escolhida será usada para a diferença. O crédito utilizado não entra como dinheiro no caixa.</small></>}
              </section>}
              {paymentMethod === 'misto' && <SplitPaymentFields total={rmaCreditId ? Math.max(0, remainingCharge) : chargeTotal} value={paymentDraft} onChange={setPaymentDraft} disabled={isCheckingOut || !canCheckout} />}
              {paymentMethod === 'faturado' && selectedCustomer && !credit && (
                <p role="status">Não foi possível consultar o crédito deste cliente.</p>
              )}
              {paymentMethod === 'faturado' && selectedCustomer && credit && (
                <div className="b2b-credit-summary">
                  <strong>Crédito B2B</strong>
                  <span>Limite: {money.format(Number(credit?.credit_limit ?? 0))}</span>
                  <span>Utilizado: {money.format(customerOpenCredit)}</span>
                  <span>Disponível: {money.format(Math.max(0, customerCreditAvailable))}</span>
                  <span>Esta venda: {money.format(chargeTotal)}</span>
                </div>
              )}

            </>
          </div>

          <div className="pdv-sale-footer">
              <style>{`
                .pdv-desktop-key, .pdv-observation-toggle { display: none; }
                .pdv-observation-disclosure { display: contents; }
                @media (min-width: 768px) and (pointer: fine) {
                  .pdv-checkout-layout .pdv-right { min-width: 0; }
                  .pdv-checkout-layout .pdv-sale-footer { position: sticky; bottom: 0; z-index: 3; background: var(--panel-theme-surface, var(--dh-surface)); padding-block: 6px; }
                  .pdv-checkout-layout .pdv-customer-fields { grid-template-columns: minmax(100px, 1fr) minmax(0, 2fr); gap: 8px; }
                  .pdv-checkout-layout .pdv-cart-table td { padding-block: 6px; }
                  .pdv-checkout-layout .pdv-sale-scroll { min-width: 0; gap: 8px; }
                  .pdv-checkout-layout .pdv-form { gap: 8px; }
                  .pdv-checkout-layout .pdv-form-section { gap: 6px; }
                  .pdv-checkout-layout .pdv-total-bar { padding-block: 8px; }
                  .pdv-checkout-layout .pdv-checkout-actions { gap: 6px; }
                  .pdv-checkout-layout .pdv-checkout-btn { min-height: 40px; padding-block: 7px; }
                  .pdv-checkout-layout .pdv-desktop-key { display: inline-block; font: inherit; font-size: 11px; line-height: 1.3; padding: 2px 4px; border: 1px solid currentColor; border-radius: 4px; opacity: .85; white-space: nowrap; }
                  .pdv-checkout-layout .pdv-observation-disclosure { display: block; }
                  .pdv-checkout-layout .pdv-observation-toggle { display: inline-flex; align-items: center; min-height: 32px; padding: 4px 0; background: transparent; border: 0; color: var(--dh-accent-text); font: inherit; cursor: pointer; }
                  .pdv-checkout-layout .pdv-observation-toggle:disabled { display: none; }
                  .pdv-checkout-layout .pdv-observation-disclosure[data-expanded="false"] .pdv-observations { display: none; }
                  .partner-panel[data-panel-theme="white"] .pdv-checkout-layout .pdv-search-hint { color: #475569; }
                  .partner-panel[data-panel-theme="white"] .pdv-checkout-layout .pdv-checkout-btn:disabled { color: #64748b; }
                }
              `}</style>
              <div className="pdv-total-bar">
                <span>Total ({priceTableName(priceTable, priceLists)})</span>
                <strong>{money.format(chargeTotal)}</strong>
              </div>

              {canCheckout ? (
                <>
                {rescuedSale && onSavePreSale && <button type="button" className="module-submit-btn pdv-save-presale-btn" onClick={() => void handleSavePreSale()} disabled={!networkAvailable || cart.length === 0 || isCheckingOut || hasPendingSale || cartHasWrongBranch}>
                  <ClipboardList size={18} /> {isSavingPreSale ? 'Salvando alterações...' : 'Salvar alterações da pré-venda'}
                </button>}
                <div className="pdv-checkout-actions">
                  {!rescuedSale && onCreatePreSale && <button type="button" className="module-cancel-btn pdv-checkout-btn pdv-save-order-btn" onClick={() => void handleSaveOrder()} disabled={!networkAvailable || cart.length === 0 || isCheckingOut || hasPendingSale || cartHasWrongBranch}>
                    <ClipboardList size={18} /> {isSavingPreSale ? 'Salvando...' : 'Salvar pedido'} <kbd className="pdv-desktop-key">F8</kbd>
                  </button>}
                  <button className="module-submit-btn pdv-checkout-btn" data-pdv-shortcut="print" onClick={() => handleCheckout(true)} disabled={!networkAvailable || cart.length === 0 || isCheckingOut || billedSaleBlocked || hasPendingSale || cartHasWrongBranch}>
                    <Printer size={18} /> {isCheckingOut ? 'Finalizando...' : 'Finalizar e imprimir'} <kbd className="pdv-desktop-key">F9</kbd>
                  </button>
                  <button className="module-cancel-btn pdv-checkout-btn" data-pdv-shortcut="finish" onClick={() => handleCheckout(false)} disabled={!networkAvailable || cart.length === 0 || isCheckingOut || billedSaleBlocked || hasPendingSale || cartHasWrongBranch}>
                    <Check size={18} /> Finalizar sem imprimir <kbd className="pdv-desktop-key">F10</kbd>
                  </button>
                </div>
                </>
              ) : (
                <div className="pdv-restricted-checkout">
                  <LockIcon size={16} />
                  <span>Finalização de venda restrita a Caixa, Gerente ou Administrador.</span>
                </div>
              )}

          {completed && (
            <div className="sent-message" role="status">
              <Check size={15} /> Venda finalizada! Pronto para uma nova venda. Cupom, etiqueta e envio no Histórico.
            </div>
          )}
          {orderSaved && !completed && (
            <div className="sent-message" role="status">
              <Check size={15} /> Pedido salvo em Pedidos em aberto. Os itens com controle de estoque ficam reservados.
            </div>
          )}
          {checkoutError && <p className="otp-error-msg" role="alert">{checkoutError}</p>}
          </div>
        </div>
      </div>

      {isActive && !cameraOpen && <nav className="pdv-mobile-actions" aria-label="Atalhos da venda">
        <button type="button" ref={searchButtonRef} disabled={cartLocked} aria-expanded={mobileSearchOpen}
          aria-controls={searchBarId} onClick={openMobileSearch}><Search size={19} aria-hidden="true" /><span>Buscar</span></button>
        <select className="pdv-mobile-price-table" aria-label="Tipo de cliente no PDV"
          value={clientType} disabled={cartLocked} onChange={event => handleClientTypeChange(event.target.value as ClientType)}>
          <option value="varejo">Varejo</option>
          <option value="atacado">Atacado</option>
        </select>
        <button type="button" onClick={() => { setMobileSearchOpen(false); setReviewOpen(false); goToSaleSection(cartSectionRef.current); }}><ShoppingCart size={19}/><span>Carrinho · {cart.reduce((count, item) => count + item.quantity, 0)}</span></button>
        <button type="button" className="pdv-mobile-review" disabled={!cart.length || cartLocked} aria-expanded={reviewingSale} onClick={() => { setMobileSearchOpen(false); if (reviewingSale) goToSaleSection(paymentSectionRef.current); else setReviewOpen(true); }}><strong>{money.format(chargeTotal)}</strong><span>Revisar venda</span></button>
      </nav>}
      </fieldset>
    </>
  );
}
