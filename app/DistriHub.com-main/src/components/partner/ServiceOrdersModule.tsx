import type { ReceiptDetails } from '../../lib/salePrint';
import { checklistItems, checklistResults, checklistComplete as isChecklistComplete, checklistText, readChecklist, validChecklistResult, type Checklist } from '../../lib/serviceChecklist';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays, Camera,
  Ban, CircleDollarSign, Copy, FileDown, Pencil, Printer,
  ClipboardList,
  ImagePlus,
  Package,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';

import type {
  BusinessSegment,
  PartnerBranch,
  PartnerCustomer,
  PartnerProduct,
  ServiceOrder,
  ServiceOrderStatus, ServiceOrderItem,
} from '../../types';

import { supabase } from '../../lib/supabase';
import { useSessionDraftState } from '../../hooks/useSessionDraft';
import { OperationAttempts, pendingPhotos, type OperationAttempt } from '../../lib/operationAttempts';
import { ServiceOrderRejected, createServiceOrder, serviceOrderStatusLabels, servicePartPrice, uploadServicePhotos, type ServiceOrderPayload, type ServiceScheduleVisit } from '../../lib/serviceOrders';
import { ServiceOrderDetails, type ServiceOrderCostAccess } from './ServiceOrderDetails';
import { ActionsMenu } from './SaleActionsMenu';
import './ServiceOrdersModule.css';
import { printServiceOrder } from '../../lib/serviceOrderPrint';
import type { AgendaVisit } from './ServiceOrderAgenda';

const ServiceOrderAgenda = lazy(() => import('./ServiceOrderAgenda').then(module => ({ default: module.ServiceOrderAgenda })));

type Props = {
  userId?: string;
  authUserId?: string;
  costAccess?: ServiceOrderCostAccess;
  onCostsChanged?: () => void;
  onChanged?: () => void;
  segment: BusinessSegment;
  branches: PartnerBranch[];
  customers: PartnerCustomer[];
  products: PartnerProduct[];
  selectedBranchId: string | null;
  printDetails?: ReceiptDetails;
  warrantyTerms?: string;
  onUpdateWarrantyTerms?: (value: string) => Promise<unknown>;
  isActive?: boolean;
};

type DraftItem = {
  product_id: string | null;
  manual_id?: string;
  unit_cost?: number;
  name: string;
  quantity: number;
  unit_price: number;
  stock: number;
  is_service: boolean;
};
const draftItemKey = (item: DraftItem) => item.manual_id ?? item.product_id ?? item.name;
const manualCustomerOption = '__manual__';

type Photo = {
  id: string;
  file: File;
  type: 'entry' | 'exit';
  label: string;
  preview: string;
};

const money = (value: number) =>
  value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

const orderInputStyle: React.CSSProperties = {
  width: '100%',
  backgroundColor: 'var(--dh-surface)',
  color: 'var(--dh-text)',
  border: '1px solid var(--dh-border)',
  borderRadius: 8,
  padding: '10px 12px',
  fontSize: 14,
  outline: 'none',
  boxSizing: 'border-box',
};

const orderLabelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  color: 'var(--dh-text)',
  fontWeight: 600,
  fontSize: 14,
};

export function ServiceOrdersModule(props: Props) {
  return <ServiceOrdersContent key={`${props.authUserId ?? props.userId}:${props.userId}:${props.selectedBranchId}`} {...props} />;
}

function ServiceOrdersContent({
  userId,
  authUserId,
  costAccess,
  onCostsChanged,
  onChanged,
  segment,
  branches,
  customers,
  products,
  selectedBranchId,
  warrantyTerms,
  onUpdateWarrantyTerms,
  printDetails,
  isActive = true,
}: Props) {
  const [warrantyDraft, setWarrantyDraft] = useState<string | null>(null);
  const [savingWarranty, setSavingWarranty] = useState(false);
  const [warrantyFeedback, setWarrantyFeedback] = useState<{ message: string; error?: boolean }>();

  async function saveWarranty(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onUpdateWarrantyTerms || warrantyDraft === null || savingWarranty) return;
    setSavingWarranty(true);
    setWarrantyFeedback(undefined);
    try {
      await onUpdateWarrantyTerms(warrantyDraft.trim());
      setWarrantyDraft(null);
      setWarrantyFeedback({ message: 'Termo de garantia salvo.' });
    } catch (error) {
      setWarrantyFeedback({ error: true, message: error instanceof Error ? error.message : 'Não foi possível salvar o termo de garantia. Tente novamente.' });
    } finally {
      setSavingWarranty(false);
    }
  }

  const [showAgenda, setShowAgenda] = useState(false);
  const [scheduledVisit, setScheduledVisit] = useSessionDraftState<ServiceScheduleVisit | null>('service-order:scheduled-visit', null);
  const [orders, setOrders] = useState<ServiceOrder[]>([]);
  const [open, setOpen] = useSessionDraftState('service-order:open', false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [documentError, setDocumentError] = useState<{ scope: string; message: string } | null>(null);
  const [exportingOrder, setExportingOrder] = useState<string | null>(null);
  const exportLock = useRef(false);
  const [statusFilter, setStatusFilter] = useState<ServiceOrderStatus | ''>('');
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [readVersion, setReadVersion] = useState(0);
  const [preparingPhotos, setPreparingPhotos] = useState(false);
  const readGeneration = useRef(0);
  const photoLock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const saveLock = useRef(false);
  const [pendingAttempt, setPendingAttempt] = useState<OperationAttempt<ServiceOrderPayload> | null>(null);
  const [details, setDetails] = useState<ServiceOrder | null>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const detailsId = details?.id;
  const [editRequest, setEditRequest] = useState<{ orderId: string; mode: 'edit' | 'cost' } | null>(null);
  useEffect(() => {
    if (!detailsId) return;
    const container = detailsRef.current;
    const section = editRequest?.mode === 'cost' ? 'Custos das peças avulsas' : 'Editar ordem de serviço';
    const target = editRequest?.orderId === detailsId
      ? container?.querySelector('[aria-label="' + section + '"]') ?? container
      : container;
    target?.scrollIntoView?.({ block: 'start' });
  }, [detailsId, editRequest]);
  const [cancelRequestedId, setCancelRequestedId] = useState<string | null>(null);
  const attemptScope = (authUserId ?? userId) + ':' + userId + ':' + selectedBranchId;
  const scopeRef = useRef(attemptScope); scopeRef.current = attemptScope;

  const [customerId, setCustomerId] = useSessionDraftState('service-order:customer-id', '');
  const [manualCustomerName, setManualCustomerName] = useSessionDraftState('service-order:manual-customer-name', '');
  const [manualCustomerEmail, setManualCustomerEmail] = useSessionDraftState('service-order:manual-customer-email', '');
  const [manualCustomerAddress, setManualCustomerAddress] = useSessionDraftState('service-order:manual-customer-address', '');
  const [manualCustomerPhone, setManualCustomerPhone] = useSessionDraftState('service-order:manual-customer-phone', '');
  const [equipmentType, setEquipmentType] = useSessionDraftState('service-order:equipment-type', '');
  const [identification, setIdentification] = useSessionDraftState('service-order:identification', '');
  const [serial, setSerial] = useSessionDraftState('service-order:serial', '');
  const [accessories, setAccessories] = useSessionDraftState('service-order:accessories', '');
  const [condition, setCondition] = useSessionDraftState('service-order:condition', '');
  const [damage, setDamage] = useSessionDraftState('service-order:damage', '');
  const [notes, setNotes] = useSessionDraftState('service-order:notes', '');
  const [labor, setLabor] = useSessionDraftState('service-order:labor', '');
  const [preRepairChecklist, setPreRepairChecklist] = useSessionDraftState<Checklist>('service-order:checklist', {});
  const [customerAcknowledged, setCustomerAcknowledged] = useSessionDraftState('service-order:customer-acknowledged', false);
  const previousWarranty = useRef(warrantyTerms ?? '');
  useEffect(() => {
    const current = warrantyTerms ?? '';
    if (previousWarranty.current !== current) {
      previousWarranty.current = current;
      if (!pendingAttempt) setCustomerAcknowledged(false);
    }
  }, [warrantyTerms, pendingAttempt, setCustomerAcknowledged]);
  const presentedWarranty = pendingAttempt?.payload.warranty_terms ?? warrantyTerms ?? '';

  const [productSearch, setProductSearch] = useSessionDraftState('service-order:product-search', '');
  const [items, setItems] = useSessionDraftState<DraftItem[]>('service-order:items', []);
  const [manualName, setManualName] = useSessionDraftState('service-order:manual-name', '');
  const [manualCost, setManualCost] = useSessionDraftState('service-order:manual-cost', '');
  const [manualPrice, setManualPrice] = useSessionDraftState('service-order:manual-price', '');
  const [manualQuantity, setManualQuantity] = useSessionDraftState('service-order:manual-quantity', '1');
  const [entryPhotos, setEntryPhotos] = useState<Photo[]>([]);
  const [exitPhotos, setExitPhotos] = useState<Photo[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const photos = [...entryPhotos, ...exitPhotos];
  const photosRef = useRef(photos); photosRef.current = photos;
  useEffect(() => () => { photosRef.current.forEach(photo => URL.revokeObjectURL(photo.preview)); }, []);
  useEffect(() => { if (!isActive) setDetails(null); }, [isActive]);

  const [duplicatedFrom, setDuplicatedFrom] = useState('');
  const orderFormRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && duplicatedFrom) orderFormRef.current?.scrollIntoView?.({ block: 'start' });
  }, [open, duplicatedFrom]);

  const entryFileRef = useRef<HTMLInputElement>(null);
  const exitFileRef = useRef<HTMLInputElement>(null);

  const branch = branches.find(
    (item) => item.id === selectedBranchId
  );
  const branchCustomers = customers.filter(
    (customer) => !customer.branch_id || customer.branch_id === selectedBranchId
  );
  const selectedCustomer = branchCustomers.find((customer) => customer.id === customerId);
  const customerAddress = selectedCustomer
    ? [
        selectedCustomer.address,
        selectedCustomer.address_number,
        selectedCustomer.complement,
        selectedCustomer.neighborhood,
        selectedCustomer.city,
        selectedCustomer.state,
        selectedCustomer.zip_code,
      ].map((value) => value?.trim()).filter(Boolean).join(', ')
    : '';

  const availableProducts = useMemo(() => {
    const term = productSearch.trim().toLowerCase();

    if (!term) return [];

    return products.filter((product) => {
      if (product.branch_id !== selectedBranchId) {
        return false;
      }

      return (
        product.name.toLowerCase().includes(term) ||
        (product.sku ?? '').toLowerCase().includes(term)
      );
    });
  }, [products, selectedBranchId, productSearch]);

  const partsTotal = items.reduce(
    (total, item) =>
      total + item.unit_price * item.quantity,
    0
  );

  const laborTotal = Number(labor) || 0;

  const total = partsTotal + laborTotal;
  const checklistLabels = checklistItems(equipmentType);
  const checklistComplete = isChecklistComplete(equipmentType, preRepairChecklist);
  function restorePayload(payload: ServiceOrderPayload) {
    setScheduledVisit(payload.schedule_visit ?? null);
    setCustomerId(payload.manual_customer ? manualCustomerOption : payload.customer_id ?? '');
    setManualCustomerName(payload.manual_customer?.name ?? '');
    setManualCustomerEmail(payload.manual_customer?.email ?? '');
    setManualCustomerAddress(payload.manual_customer?.address ?? '');
    setManualCustomerPhone(payload.manual_customer?.phone ?? '');
    setEquipmentType(payload.equipment_type); setIdentification(payload.identification);
    setSerial(payload.serial); setAccessories(payload.accessories); setCondition(payload.condition); setDamage(payload.damage);
    setNotes(payload.draft_notes ?? payload.notes); setLabor(String(payload.labor_total));
    setItems(payload.items.map(item => ({ ...item, name: item.product_id ? products.find(p => p.id === item.product_id)?.name ?? 'Peça' : item.name ?? 'Peça manual', stock: products.find(p => p.id === item.product_id)?.stock ?? 0, is_service: Boolean(products.find(p => p.id === item.product_id)?.is_service) })));
    setPreRepairChecklist(readChecklist(payload.notes, payload.equipment_type, 'entrada')); setCustomerAcknowledged(true); setOpen(true);
  }
  useEffect(() => {
    let active = true;
    setPendingAttempt(null);
    if (!userId || !selectedBranchId || typeof window === 'undefined') return;
    try {
      const previous = new OperationAttempts(window.localStorage).pending<ServiceOrderPayload>(attemptScope, 'service-order');
      if (previous) {
        setPendingAttempt(previous);
        restorePayload(previous.payload);
        void pendingPhotos(attemptScope + ':' + previous.id).then(files => {
          if (!active) return;
          const photos = files.map(photo => ({ ...photo, preview: URL.createObjectURL(photo.file) }));
          setEntryPhotos(photos.filter(p => p.type === 'entry')); setExitPhotos(photos.filter(p => p.type === 'exit'));
        }).catch(() => { if (active) setSaveError('A tentativa foi preservada, mas as fotos precisam ser selecionadas novamente.'); });
      }
    } catch (cause) { setSaveError(cause instanceof Error ? cause.message : 'Não foi possível recuperar a OS pendente.'); }
    return () => { active = false; };
    // Recovery runs only when the authenticated company/branch changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attemptScope]);
  const possibleRecurrence = Boolean((serial.trim() || identification.trim()) && orders.some((order) => (
    (serial.trim() && order.serial_number?.trim() === serial.trim()) ||
    (identification.trim() && order.equipment_identification?.trim() === identification.trim())
  )));

  useEffect(() => {
    let active = true;
    async function loadOrders() {
      const request = ++readGeneration.current;
      if (!isActive) return;
      if (!selectedBranchId) {
        setOrders([]);
        setLoadError(null);
        setLoadingOrders(false);
        return;
      }
      if (!supabase || !userId) {
        setLoadError('Conecte-se para carregar as Ordens de Serviço.');
        return;
      }
      setLoadingOrders(true); setLoadError(null);
      try {
      let query = supabase
        .from('service_orders')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', {
          ascending: false,
        });

      query = query.eq('branch_id', selectedBranchId);

      const { data, error } = await query;

      if (error) {
        throw error;
      }

      if (active && request === readGeneration.current) setOrders((data as ServiceOrder[]) ?? []);
      } catch (cause) {
        if (active && request === readGeneration.current) setLoadError(cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : 'Não foi possível carregar as Ordens de Serviço.');
      } finally { if (active && request === readGeneration.current) setLoadingOrders(false); }
    }

    loadOrders();
    return () => { active = false; };
  }, [userId, selectedBranchId, isActive, readVersion]);

  const searchTerm = search.trim().toLocaleLowerCase('pt-BR').replace(/^(os\s+)?#?/, '');
  const filteredOrders = orders.filter(order =>
    (!statusFilter || order.status === statusFilter) &&
    [order.os_number, order.id, order.customer_name, order.equipment_type, order.equipment_identification, order.serial_number, order.imei]
      .some(value => value?.toLocaleLowerCase('pt-BR').includes(searchTerm))
  );
  const terminalStatuses = ['cancelada', 'finalizada', 'entregue'];
  const readyCount = orders.filter(order => order.status === 'pronta').length;
  const activeCount = orders.filter(order => order.status !== 'pronta' && !terminalStatuses.includes(order.status)).length;

  function addProduct(product: PartnerProduct) {
    if (saveLock.current || photoLock.current) return;
    setItems((current) => {
      const existing = current.find(
        (item) => item.product_id === product.id
      );

      if (existing) {
        return current.map((item) => {
          if (item.product_id !== product.id) {
            return item;
          }

          const nextQuantity = product.is_service
            ? item.quantity + 1
            : Math.min(
                item.quantity + 1,
                product.stock
              );

          return {
            ...item,
            quantity: nextQuantity,
          };
        });
      }

      if (!product.is_service && product.stock < 1) {
        return current;
      }

      return [
        ...current,
        {
          product_id: product.id,
          name: product.name,
          quantity: 1,
          unit_price: product.sale_price,
          stock: product.stock,
          is_service: product.is_service,
        },
      ];
    });
  }

  function addManualPart() {
    if (saveLock.current || photoLock.current) return;
    const price = servicePartPrice(manualPrice);
    const cost = servicePartPrice(manualCost);
    if (!Number.isFinite(cost)) { setSaveError('Informe o custo unitário da peça. Use 0 se não houve custo.'); return; }
    const quantity = Number(manualQuantity);
    if (!manualName.trim() || manualName.trim().length > 200 || !Number.isFinite(price) || !Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      setSaveError('Informe a descrição da peça, quantidade de 1 a 999 e preço unitário válido (ex.: 150,00).');
      return;
    }
    if (items.length >= 100) { setSaveError('A OS permite até 100 itens.'); return; }
    setItems(current => [...current, { product_id: null, manual_id: crypto.randomUUID(), name: manualName.trim(), quantity, unit_price: price, unit_cost: cost, stock: 0, is_service: false }]);
    setManualName(''); setManualPrice(''); setManualCost(''); setManualQuantity('1'); setSaveError(null);
  }

  function removeProduct(itemKey: string) {
    if (saveLock.current || photoLock.current) return;
    setItems((current) =>
      current.filter(
        (item) => draftItemKey(item) !== itemKey
      )
    );
  }

  function resetForm() {
    [...entryPhotos, ...exitPhotos].forEach((photo) => {
      URL.revokeObjectURL(photo.preview);
    });

    setOpen(false);
    setDuplicatedFrom('');
    setScheduledVisit(null);
    setCustomerId('');
    setManualCustomerName('');
    setManualCustomerEmail('');
    setManualCustomerAddress('');
    setManualCustomerPhone('');
    setEquipmentType('');
    setIdentification('');
    setSerial('');
    setAccessories('');
    setCondition('');
    setDamage('');
    setNotes('');
    setLabor('');
    setPreRepairChecklist({});
    setCustomerAcknowledged(false);
    setProductSearch('');
    setItems([]);
    setManualName(''); setManualPrice(''); setManualCost(''); setManualQuantity('1');
    setEntryPhotos([]);
    setExitPhotos([]);
    setPhotoError(null);
    setSaveError(null);
  }

  function openOrder(order: ServiceOrder, mode: 'view' | 'edit' | 'cancel' | 'cost') {
    if (saveLock.current || photoLock.current) return;
    setCancelRequestedId(mode === 'cancel' ? order.id : null);
    setEditRequest(mode === 'edit' || mode === 'cost' ? { orderId: order.id, mode } : null);
    setDetails(order);
  }

  async function exportOrder(order: ServiceOrder, format: 'print' | 'pdf') {
    const client = supabase;
    if (!client || exportLock.current || saveLock.current || photoLock.current || order.user_id !== userId || order.branch_id !== selectedBranchId) return;
    const popup = format === 'print' ? window.open('', '_blank', 'width=900,height=800') : null;
    if (format === 'print' && !popup) {
      setDocumentError({ scope: attemptScope, message: 'Permita a abertura de janelas para imprimir a OS.' });
      return;
    }
    exportLock.current = true;
    setExportingOrder(order.id);
    setDocumentError(null);
    try {
      const [saved, items] = await Promise.all([
        client.from('service_orders').select('*').eq('id', order.id).eq('user_id', order.user_id).eq('branch_id', order.branch_id).maybeSingle(),
        client.from('service_order_items').select('*').eq('service_order_id', order.id).eq('user_id', order.user_id).eq('branch_id', order.branch_id).order('created_at'),
      ]);
      if (!mounted.current || scopeRef.current !== attemptScope) { popup?.close(); return; }
      if (saved.error || items.error) throw saved.error ?? items.error;
      if (!saved.data) throw new Error('A OS não foi encontrada nesta filial.');
      const savedOrder = saved.data as ServiceOrder;
      const customer = branchCustomers.find(entry => entry.id === savedOrder.customer_id);
      const parts = (items.data ?? []) as ServiceOrderItem[];
      if (popup) await printServiceOrder(savedOrder, parts, printDetails, undefined, customer, popup);
      else {
        const { downloadServiceOrderPdf } = await import('../../lib/serviceOrderPdf');
        if (!mounted.current || scopeRef.current !== attemptScope) return;
        await downloadServiceOrderPdf(savedOrder, parts, printDetails, customer);
      }
    } catch (cause) {
      popup?.close();
      if (mounted.current && scopeRef.current === attemptScope) {
        const message = cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : 'Não foi possível gerar o documento da OS.';
        setDocumentError({ scope: attemptScope, message });
      }
    } finally {
      exportLock.current = false;
      if (mounted.current) setExportingOrder(null);
    }
  }

  function startScheduledOrder(visit: AgendaVisit) {
    if (open || pendingAttempt || saveLock.current || photoLock.current) return;
    if (!branchCustomers.some(customer => customer.id === visit.customer_id)) {
      throw new Error('O cliente deste agendamento não está mais disponível nesta filial.');
    }
    resetForm();
    setCustomerId(visit.customer_id);
    setIdentification(visit.equipment);
    setNotes(visit.description);
    setScheduledVisit({ schedule_id: visit.schedule_id, original_day: visit.original_day });
    setDetails(null);
    setShowAgenda(false);
    setOpen(true);
  }

  async function openScheduledOrder(orderId: string) {
    if (!supabase) throw new Error('Serviço indisponível.');
    const { data, error } = await supabase.from('service_orders').select('*').eq('id', orderId)
      .eq('user_id', userId ?? '').eq('branch_id', selectedBranchId ?? '').single();
    if (error || !data) throw new Error('Não foi possível abrir a OS vinculada a esta visita.');
    if (!mounted.current) return;
    openOrder(data as ServiceOrder, 'view');
    setShowAgenda(false);
  }

  function duplicateOrder(order: ServiceOrder) {
    if (open || pendingAttempt || saveLock.current || photoLock.current ||
        order.user_id !== userId || order.branch_id !== selectedBranchId) return;

    const registeredCustomer = branchCustomers.find(customer => customer.id === order.customer_id);
    resetForm();
    if (registeredCustomer) {
      setCustomerId(registeredCustomer.id);
    } else if (order.customer_name?.trim()) {
      setCustomerId(manualCustomerOption);
      setManualCustomerName(order.customer_name);
      setManualCustomerEmail(order.customer_email ?? '');
      setManualCustomerAddress(order.customer_address ?? '');
      setManualCustomerPhone(order.customer_phone ?? '');
    }
    setEquipmentType(order.equipment_type ?? '');
    setIdentification(order.equipment_identification || [order.equipment_brand, order.equipment_model].filter(Boolean).join(' '));
    setSerial(order.serial_number || order.imei || '');
    setAccessories(order.accessories_left ?? '');
    setCondition(order.physical_condition ?? '');
    setDamage(order.entry_damage ?? '');
    const previousNotes = order.entry_notes?.split(/\[Checklist de entrada\]|Cliente ciente das condições de entrada:/)[0]?.trim();
    setNotes(previousNotes || [order.reported_issue, order.observations].filter(Boolean).join('\n'));
    setDuplicatedFrom(order.os_number || order.id.slice(0, 8));
    setOpen(true);
  }

  async function compressPhoto(file: File): Promise<File> {
    const maxBytes = 300 * 1024;
    if (!file.type.startsWith('image/')) {
      throw new Error(`O arquivo "${file.name}" não é uma imagem válida.`);
    }

    const sourceUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = sourceUrl;
      await image.decode();
      const maxDimension = Math.max(image.width, image.height);
      const dimensions = [1600, 1400, 1200, 1000, 800, 640, 480, 360];

      for (const dimension of dimensions) {
        const scale = Math.min(1, dimension / maxDimension);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext('2d');
        if (!context) continue;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        for (let quality = 0.82; quality >= 0.22; quality -= 0.1) {
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
          if (blob && blob.size <= maxBytes) {
            return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.webp`, { type: 'image/webp' });
          }
        }
      }

      throw new Error(`Não foi possível comprimir "${file.name}" para até 300 KB. Escolha uma imagem menor.`);
    } finally {
      URL.revokeObjectURL(sourceUrl);
    }
  }

  async function addPhotos(files: FileList | null, type: 'entry' | 'exit') {
    if (!files || saveLock.current || photoLock.current) {
      return;
    }
    setPhotoError(null);

    const current = type === 'entry' ? entryPhotos : exitPhotos;
    const setter = type === 'entry' ? setEntryPhotos : setExitPhotos;

    const remaining = 8 - current.length;

    if (remaining <= 0) {
      return;
    }

    const selectedFiles = Array.from(files).slice(
      0,
      remaining
    );

    let compressedFiles: File[];
    photoLock.current = true; setPreparingPhotos(true);
    try {
      compressedFiles = await Promise.all(selectedFiles.map((file) => compressPhoto(file)));
    } catch (error) {
      if (mounted.current) setPhotoError(error instanceof Error ? error.message : 'Não foi possível preparar a foto para upload.');
      return;
    } finally { photoLock.current = false; if (mounted.current) setPreparingPhotos(false); }
    if (!mounted.current) return;
    const newPhotos: Photo[] = compressedFiles.map(
      (file, index) => ({
        id: pendingAttempt?.payload.photo_ids?.filter(meta => meta.type === type && !photos.some(photo => photo.id === meta.id))[index]?.id ?? crypto.randomUUID(),
        file,
        type,
        label:
          current.length === 0 && index === 0
            ? type === 'entry' ? 'Frente' : 'Saída'
            : type === 'entry' ? 'Entrada' : 'Saída',
        preview: URL.createObjectURL(file),
      })
    );

    setter((existing) => [...existing, ...newPhotos]);
  }

  async function saveOrder() {
    if (saveLock.current || photoLock.current) return;
    if (!supabase || !userId || !selectedBranchId) { setSaveError('Selecione uma filial e entre na conta.'); return; }
    if (!pendingAttempt && (!checklistComplete || !customerAcknowledged)) { setSaveError('Complete a vistoria e confirme as condições de entrada.'); return; }
    if (!equipmentType.trim() && !identification.trim() && !serial.trim()) { setSaveError('Informe o equipamento ou identificação.'); return; }
    if (!Number.isFinite(Number(labor || 0)) || Number(labor || 0) < 0) { setSaveError('Informe um valor de mão de obra válido.'); return; }
    if (customerId === manualCustomerOption && !manualCustomerName.trim()) { setSaveError('Informe o nome do cliente.'); return; }
    if (customerId === manualCustomerOption && (manualCustomerName.trim().length > 200 || manualCustomerEmail.trim().length > 320 || manualCustomerAddress.trim().length > 1000 || manualCustomerPhone.trim().length > 50)) { setSaveError('Confira os dados do cliente: nome, e-mail, endereço ou telefone excedem o limite permitido.'); return; }
    if (customerId === manualCustomerOption && manualCustomerEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(manualCustomerEmail.trim())) { setSaveError('Informe um e-mail válido para o cliente.'); return; }
    if (manualName.trim() || manualPrice.trim() || manualCost.trim()) { setSaveError('Adicione a peça manual à lista antes de salvar a OS ou limpe seus campos.'); return; }
    if (items.length > 100 || items.some(item => !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isFinite(item.unit_price) || item.unit_price < 0 || Math.abs(item.unit_price * 100 - Math.round(item.unit_price * 100)) > 0.00001 || (!item.product_id && (!item.name.trim() || item.name.trim().length > 200 || item.quantity > 999 || item.unit_price > 9999999.99)))) { setSaveError('Confira a descrição, quantidade e preço das peças.'); return; }
    saveLock.current = true; setSaving(true); setSaveError(null);
    const currentScope = attemptScope;
    let attempts: OperationAttempts | null = null;
    let startedCreation = false;
    let wasPending = false;
    let createdAttempt = false;
    try {
      attempts = new OperationAttempts(window.localStorage);
      wasPending = !!attempts.pending(currentScope, 'service-order');
      const payload: ServiceOrderPayload = {
        branch_id: selectedBranchId, customer_id: customerId && customerId !== manualCustomerOption ? customerId : null,
        ...(customerId === manualCustomerOption ? { manual_customer: { name: manualCustomerName.trim(), email: manualCustomerEmail.trim(), address: manualCustomerAddress.trim(), phone: manualCustomerPhone.trim() } } : {}),
        segment, equipment_type: equipmentType,
        identification, serial, accessories, condition, damage,
        draft_notes: notes,
        ...(scheduledVisit ? { schedule_visit: scheduledVisit } : {}),
        ...(pendingAttempt ? (pendingAttempt.payload.warranty_terms !== undefined ? { warranty_terms: pendingAttempt.payload.warranty_terms } : {}) : { warranty_terms: warrantyTerms ?? '' }),
        notes: pendingAttempt?.payload.notes ?? notes.trim() + '\n\n' + checklistText(equipmentType, preRepairChecklist, 'entrada') + '\nCliente ciente das condições de entrada: sim.',
        labor_total: Math.round(Number(labor || 0) * 100) / 100,
        items: items.map(item => ({ product_id: item.product_id, quantity: item.quantity, unit_price: item.unit_price, ...(!item.product_id ? { name: item.name, manual_id: item.manual_id, ...(item.unit_cost !== undefined ? { unit_cost: item.unit_cost } : {}) } : {}) })),
        photo_ids: pendingAttempt?.payload.photo_ids ?? photos.map(p => ({ id: p.id, type: p.type, label: p.label })),
      };
      const attempt = attempts.get(currentScope, 'service-order', payload);
      createdAttempt = !wasPending;
      setPendingAttempt(attempt);
      if ((attempt.payload.photo_ids?.length ?? 0) !== photos.length || attempt.payload.photo_ids?.some(meta => !photos.some(photo => photo.id === meta.id))) throw new Error('Selecione novamente as fotos pendentes para recuperar esta OS.');
      await pendingPhotos(currentScope + ':' + attempt.id, photos.map(({ id, file, type, label }) => ({ id, file, type, label })));
      startedCreation = true;
      const orderId = await createServiceOrder(supabase, attempt.id, attempt.payload);
      const { data: saved, error: readError } = await supabase.from('service_orders').select('*').eq('id', orderId).single();
      if (readError || !saved || saved.id !== orderId || saved.user_id !== userId || saved.branch_id !== selectedBranchId) throw new Error('OS criada, mas sua confirmação não pôde ser carregada. Recupere a mesma tentativa.');
      await uploadServicePhotos(supabase, userId, orderId, photos);
      attempts.confirm(currentScope, 'service-order');
      try { await pendingPhotos(currentScope + ':' + attempt.id, null); } catch { /* Saved files can be cleared on the next successful attempt. */ }
      if (mounted.current && scopeRef.current === currentScope) {
        readGeneration.current++; setLoadingOrders(false); setLoadError(null);
        setOrders(current => [saved as ServiceOrder, ...current.filter(order => order.id !== orderId)]);
        setPendingAttempt(null); resetForm(); setDetails(saved as ServiceOrder); onChanged?.();
      }
    } catch (cause) {
      const canRevise = cause instanceof ServiceOrderRejected && cause.canRevise;
      if (((!startedCreation || cause instanceof ServiceOrderRejected) && createdAttempt || canRevise) && attempts) {
        try { attempts.confirm(currentScope, 'service-order'); if (mounted.current && scopeRef.current === currentScope) { setPendingAttempt(null); if (canRevise) setCustomerAcknowledged(false); } }
        catch { /* Retain the pending identity when browser storage cannot be cleared. */ }
      }
      if (mounted.current && scopeRef.current === currentScope) setSaveError(cause instanceof Error ? cause.message : 'Não foi possível confirmar a OS. Recupere a mesma tentativa.');
    } finally { saveLock.current = false; if (mounted.current) setSaving(false); }
  }

  return (
    <section className="service-orders-module">
      <header className="service-orders-header">
        <div className="service-orders-heading">
          <span className="module-icon" aria-hidden="true"><ClipboardList size={22} /></span>
          <div>
            <h1>Ordens de Serviço</h1>
            {branch && <p>{branch.name}</p>}
          </div>
        </div>
        <div className="service-orders-header-actions">
          <button type="button" className="rma-advance-btn" disabled={!selectedBranchId} aria-expanded={showAgenda}
            onClick={() => setShowAgenda(value => !value)}>
            <CalendarDays size={18} aria-hidden="true" /> {showAgenda ? 'Fechar agenda' : 'Agenda'}
          </button>
          <button type="button" className="partner-primary-btn" disabled={!selectedBranchId} onClick={() => setOpen(true)}>
            <Plus size={18} aria-hidden="true" /> Nova OS
          </button>
        </div>
      </header>

      {showAgenda && selectedBranchId && <Suspense fallback={<p role="status">Carregando agenda…</p>}>
        <ServiceOrderAgenda active={isActive} branchId={selectedBranchId} customers={branchCustomers}
          canStartOrder={!open && !pendingAttempt && !saving && !preparingPhotos}
          onStartOrder={startScheduledOrder} onOpenOrder={openScheduledOrder} />
      </Suspense>}

      {selectedBranchId && !loadingOrders && !loadError && orders.length > 0 && (
        <dl className="service-orders-summary">
          <div className="partner-card"><dt>Em atendimento</dt><dd>{activeCount}</dd></div>
          <div className="partner-card"><dt>Prontas</dt><dd>{readyCount}</dd></div>
          <div className="partner-card"><dt>Total de OS</dt><dd>{orders.length}</dd></div>
        </dl>
      )}

      {(warrantyTerms?.trim() || onUpdateWarrantyTerms) && (
        <details className="module-card service-order-warranty">
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Termo de Garantia de Serviços</summary>
          {onUpdateWarrantyTerms && warrantyDraft !== null ? (
            <form className="rma-form" onSubmit={saveWarranty}>
              <label>Texto do termo de garantia
                <textarea className="notice-input" rows={6} value={warrantyDraft} disabled={savingWarranty}
                  onChange={event => setWarrantyDraft(event.target.value)} />
              </label>
              <div className="action-row">
                <button type="submit" className="partner-primary-btn" disabled={savingWarranty || warrantyDraft.trim() === (warrantyTerms ?? '').trim()}>
                  {savingWarranty ? 'Salvando…' : 'Salvar termo'}
                </button>
                <button type="button" className="rma-advance-btn" disabled={savingWarranty}
                  onClick={() => { setWarrantyDraft(null); setWarrantyFeedback(undefined); }}>Cancelar</button>
              </div>
              <p>O novo texto vale para as próximas ordens de serviço.</p>
            </form>
          ) : <>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginTop: 12 }}>{warrantyTerms?.trim() ? warrantyTerms : 'Nenhum termo de garantia cadastrado.'}</p>
            {onUpdateWarrantyTerms && <button type="button" className="rma-advance-btn"
              onClick={() => { setWarrantyDraft(warrantyTerms ?? ''); setWarrantyFeedback(undefined); }}>Editar termo</button>}
          </>}
          {warrantyFeedback && <p role={warrantyFeedback.error ? 'alert' : 'status'}>{warrantyFeedback.message}</p>}
        </details>
      )}

      {!selectedBranchId && (
        <div
          className="partner-card"
          style={{
            padding: 16,
            marginBottom: 18,
          }}
        >
          Selecione uma filial para visualizar ou abrir uma OS.
        </div>
      )}

      {pendingAttempt && <div className="module-card"><p>Existe uma OS aguardando confirmação. Recupere esta tentativa antes de cadastrar outra.</p><button type="button" disabled={saving} onClick={() => restorePayload(pendingAttempt.payload)}>Restaurar dados enviados</button></div>}
      {loadError && <div role="alert"><p>{loadError}</p><button type="button" className="rma-advance-btn" disabled={loadingOrders} onClick={() => setReadVersion(value => value + 1)}>Tentar carregar OS novamente</button></div>}
      {loadingOrders && <p role="status">Carregando Ordens de Serviço...</p>}
      {details && <div ref={detailsRef}><ServiceOrderDetails costAccess={costAccess} onCostsChanged={onCostsChanged} startCancellation={cancelRequestedId === details.id} printDetails={printDetails} warrantyTerms={warrantyTerms} order={details} customers={customers} onClose={() => { setDetails(null); setCancelRequestedId(null); setEditRequest(null); }} onChanged={order => { if (!mounted.current) return; readGeneration.current++; setLoadingOrders(false); setLoadError(null); setDetails(order); setOrders(current => current.map(existing => existing.id === order.id ? order : existing)); onChanged?.(); }} /></div>}
      {open && (
        <div
          className="partner-card service-order-form"
          aria-label="Nova ordem de serviço"
          ref={orderFormRef}
          style={{
            padding: 22,
            marginBottom: 24,
          }}
        >
          {scheduledVisit && <p role="status">OS vinculada a um agendamento. Revise os dados e complete a vistoria antes de salvar.</p>}
          {duplicatedFrom && <p role="status">Dados da OS #{duplicatedFrom} preenchidos. Revise o atendimento e faça a nova vistoria antes de salvar.</p>}
          <fieldset disabled={saving || preparingPhotos} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <div
            className="service-order-form-header"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <h2 style={{ margin: 0 }}>
                Nova Ordem de Serviço
              </h2>

              <small>
                Filial: {branch?.name ?? 'Não selecionada'}
              </small>
              <p role="note" style={{ margin: '8px 0 0', color: 'var(--dh-text-secondary)', fontSize: 12 }}>
                Ao salvar, os dados e anexos da tentativa são preservados neste navegador até a confirmação.
              </p>
            </div>

            <button
              type="button"
              className="partner-icon-btn"
              aria-label="Fechar formulário de nova OS"
              disabled={saving || !!pendingAttempt}
              onClick={resetForm}
            >
              <X size={20} />
            </button>
          </div>

          <div
            className="service-order-fields"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))',
              gap: 16,
              marginTop: 22,
            }}
          >
            <label style={orderLabelStyle}>
              <span style={{ color: 'var(--dh-text)' }}>Cliente</span>
              <select
                value={customerId}
                disabled={!!scheduledVisit}
                onChange={(event) => setCustomerId(event.target.value)}
                style={{ ...orderInputStyle, WebkitAppearance: 'none', appearance: 'none' }}
              >
                <option value="" style={{ backgroundColor: 'var(--dh-surface)', color: 'var(--dh-text)' }}>Sem cliente</option>
                <option value={manualCustomerOption} style={{ backgroundColor: 'var(--dh-surface)', color: 'var(--dh-text)' }}>Informar cliente manualmente</option>
                {branchCustomers.map((item) => (
                  <option key={item.id} value={item.id} style={{ backgroundColor: 'var(--dh-surface)', color: 'var(--dh-text)' }}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {customerId === manualCustomerOption && (
              <section
                aria-label="Dados do cliente manual"
                style={{ gridColumn: '1 / -1', padding: 14, borderRadius: 10, backgroundColor: 'var(--dh-surface)', border: '1px solid var(--dh-border)' }}
              >
                <h3 style={{ margin: '0 0 12px', color: 'var(--dh-text)', fontSize: 15 }}>Dados do cliente</h3>
                <div className="service-order-fields" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
                  <label style={orderLabelStyle}>
                    Nome *
                    <input required maxLength={200} value={manualCustomerName} onChange={event => setManualCustomerName(event.target.value)} style={orderInputStyle} autoComplete="name" />
                  </label>
                  <label style={orderLabelStyle}>
                    E-mail
                    <input type="email" maxLength={320} value={manualCustomerEmail} onChange={event => setManualCustomerEmail(event.target.value)} style={orderInputStyle} autoComplete="email" />
                  </label>
                  <label style={orderLabelStyle}>
                    Endereço
                    <input maxLength={1000} value={manualCustomerAddress} onChange={event => setManualCustomerAddress(event.target.value)} style={orderInputStyle} autoComplete="street-address" />
                  </label>
                  <label style={orderLabelStyle}>
                    Telefone
                    <input type="tel" maxLength={50} value={manualCustomerPhone} onChange={event => setManualCustomerPhone(event.target.value)} style={orderInputStyle} autoComplete="tel" />
                  </label>
                </div>
              </section>
            )}
            {selectedCustomer && (
              <section
                aria-label="Dados do cliente"
                style={{ gridColumn: '1 / -1', padding: 14, borderRadius: 10, backgroundColor: 'var(--dh-surface)', border: '1px solid var(--dh-border)' }}
              >
                <h3 style={{ margin: '0 0 10px', color: 'var(--dh-text)', fontSize: 15 }}>Dados do cliente</h3>
                <div className="service-order-fields" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 10, color: 'var(--dh-text)', fontSize: 13 }}>
                  <p style={{ margin: 0 }}><strong>Nome:</strong> {selectedCustomer.name}</p>
                  <p style={{ margin: 0 }}><strong>E-mail:</strong> {selectedCustomer.email || 'Não informado'}</p>
                  <p style={{ margin: 0 }}><strong>Endereço:</strong> {customerAddress || 'Não informado'}</p>
                  <p style={{ margin: 0 }}><strong>Telefone:</strong> {selectedCustomer.phone || 'Não informado'}</p>
                </div>
              </section>
            )}

            <label style={orderLabelStyle}>
              <span style={{ color: 'var(--dh-text)' }}>Tipo de equipamento</span>
              <input
                value={equipmentType}
                onChange={(event) => setEquipmentType(event.target.value)}
                placeholder="Ex.: notebook, TV, celular, eletrodoméstico..."
                style={orderInputStyle}
                className="dark-os-input"
              />
            </label>

            <label style={orderLabelStyle}>
              <span style={{ color: 'var(--dh-text)' }}>Identificação do Equipamento</span>
              <input
                value={identification}
                onChange={(event) => setIdentification(event.target.value)}
                placeholder="Modelo, patrimônio, placa, etiqueta..."
                style={{ ...orderInputStyle }}
              />
            </label>

            <label style={orderLabelStyle}>
              <span style={{ color: 'var(--dh-text)' }}>Nº de Série</span>
              <input
                value={serial}
                onChange={(event) => setSerial(event.target.value)}
                placeholder="Opcional"
                style={{ ...orderInputStyle }}
              />
            </label>
          </div>

          <div className="service-order-section" style={{ marginTop: 24, padding: 18, borderRadius: 14, backgroundColor: 'var(--dh-surface)', border: '1px solid var(--dh-border)' }}>
            <h3 style={{ margin: '0 0 16px', display: 'flex', alignItems: 'center', gap: 8, color: 'var(--dh-text)' }}>
              <ClipboardList size={18} />
              Laudo e Vistoria de Entrada
            </h3>

            <div
              className="service-order-fields"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))',
                gap: 16,
              }}
            >
              <label style={orderLabelStyle}>
                <span style={{ color: 'var(--dh-text)' }}>Acessórios Deixados</span>
                <textarea
                  value={accessories}
                  onChange={(event) => setAccessories(event.target.value)}
                  rows={4}
                  placeholder="Cabos, fontes, controles, capas..."
                  style={{ ...orderInputStyle, minHeight: 110, resize: 'vertical' }}
                />
              </label>

              <label style={orderLabelStyle}>
                <span style={{ color: 'var(--dh-text)' }}>Estado físico</span>
                <textarea
                  value={condition}
                  onChange={(event) => setCondition(event.target.value)}
                  rows={4}
                  placeholder="Riscos, trincas, amassados, desgaste..."
                  style={{ ...orderInputStyle, minHeight: 110, resize: 'vertical' }}
                />
              </label>

              <label style={orderLabelStyle}>
                <span style={{ color: 'var(--dh-text)' }}>Avarias identificadas</span>
                <textarea
                  value={damage}
                  onChange={(event) => setDamage(event.target.value)}
                  rows={4}
                  placeholder="Registre o que já existia na entrada."
                  style={{ ...orderInputStyle, minHeight: 110, resize: 'vertical' }}
                />
              </label>

              <label style={orderLabelStyle}>
                <span style={{ color: 'var(--dh-text)' }}>Observações</span>
                <textarea
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  rows={4}
                  placeholder="Sintomas, testes, observações do cliente..."
                  style={{ ...orderInputStyle, minHeight: 110, resize: 'vertical' }}
                />
              </label>
            </div>
          </div>

          <div className="service-order-section" style={{ marginTop: 18, padding: 18, borderRadius: 14, backgroundColor: 'var(--dh-surface)', border: '1px solid var(--dh-border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <div>
                <h3 style={{ margin: 0, color: 'var(--dh-text)' }}>Checklist de entrada</h3>
                <small style={{ color: 'var(--dh-text-secondary)' }}>Registre cada resultado antes do reparo. Use Com defeito para avarias ou sinais de umidade. Se não foi possível avaliar, escolha Não testado.</small>
              </div>
              <span style={{ padding: '5px 9px', borderRadius: 999, background: checklistComplete ? 'var(--dh-success-bg)' : 'var(--dh-surface)', color: checklistComplete ? 'var(--dh-success)' : 'var(--dh-warning)', fontSize: 11, fontWeight: 700 }}>
                {checklistComplete ? 'Completo' : 'Obrigatório'}
              </span>
            </div>
            <div className="service-order-fields" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 10, marginTop: 14 }}>
              {checklistLabels.map(([key, label]) => (
                <label key={key} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 11, border: '1px solid var(--dh-border)', borderRadius: 9, color: 'var(--dh-text)', fontSize: 13, cursor: 'pointer' }}>
                  {label}
                  <select aria-label={`Entrada: ${label}`} style={{ ...orderInputStyle, minWidth: 0 }} value={validChecklistResult(preRepairChecklist[key]) ? preRepairChecklist[key] : ''} onChange={(event) => { if (!saveLock.current) setPreRepairChecklist((current) => ({ ...current, [key]: event.target.value as Checklist[string] })); }}>
                    <option value="">Selecione</option>{checklistResults.map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <button type="button" className="rma-advance-btn" onClick={() => { if (!saveLock.current) setPreRepairChecklist(current => Object.fromEntries(checklistLabels.map(([key]) => [key, validChecklistResult(current[key]) ? current[key] : 'Não testado']))); }}>Marcar pendentes como não testados</button>
            {possibleRecurrence && (
              <div style={{ marginTop: 12, padding: 11, borderRadius: 9, background: 'var(--dh-surface)', border: '1px solid var(--dh-border)', color: 'var(--dh-warning)', fontSize: 12 }}>
                Possível reincidência: já existe uma OS com a mesma identificação ou número de série nesta filial. Verifique a garantia antes de prosseguir.
              </div>
            )}
            {presentedWarranty.trim() && <details style={{ marginTop: 14 }}><summary>Termo de garantia desta OS</summary><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{presentedWarranty}</p></details>}
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 14, color: 'var(--dh-text)', fontSize: 12, cursor: 'pointer' }}>
              <input type="checkbox" checked={customerAcknowledged} onChange={(event) => setCustomerAcknowledged(event.target.checked)} />
              Cliente informado e de acordo com as condições registradas, acessórios, avarias de entrada e termo de garantia apresentado.
            </label>
          </div>

          <div style={{ marginTop: 22 }}>
            {photoError && (
              <div role="alert" style={{ marginBottom: 12, padding: 11, borderRadius: 9, background: 'var(--dh-surface)', border: '1px solid var(--dh-border)', color: 'var(--dh-danger)', fontSize: 12 }}>
                {photoError}
              </div>
            )}
            <div
              className="service-order-fields"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                gap: 16,
              }}
            >
              {saveError && <div className="branch-action-error" role="alert" style={{ marginBottom: 14 }}>{saveError}</div>}
              <div
                className="service-order-section"
                style={{
                  padding: 18,
                  borderRadius: 14,
                  backgroundColor: 'var(--dh-surface)',
                  border: '1px solid var(--dh-border)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    marginBottom: 12,
                  }}
                >
                  <h3 style={{ margin: 0 }}>
                    <Camera size={18} />
                    Fotos de entrada
                  </h3>
                  <small style={{ color: 'var(--dh-text-secondary)' }}>Compressão WebP automática, até 300 KB</small>

                  <button
                    className="partner-secondary-btn"
                    onClick={() => entryFileRef.current?.click()}
                    disabled={entryPhotos.length >= 8}
                  >
                    <ImagePlus size={17} />
                    Adicionar foto
                  </button>
                </div>

                <input
                  ref={entryFileRef}
                  hidden
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(event) => addPhotos(event.target.files, 'entry')}
                />

                {entryPhotos.length > 0 ? (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill,minmax(120px,1fr))',
                      gap: 10,
                    }}
                  >
                    {entryPhotos.map((photo) => (
                      <div key={photo.id}>
                        <img
                          src={photo.preview}
                          alt={photo.label}
                          style={{
                            width: '100%',
                            aspectRatio: 1,
                            objectFit: 'cover',
                            borderRadius: 10,
                          }}
                        />

                        <small>{photo.label} · ENTRADA</small>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    style={{
                      padding: 20,
                      border: '1px dashed var(--dh-border)',
                      borderRadius: 10,
                      opacity: 0.65,
                    }}
                  >
                    Registre frente, verso/lados e detalhes das avarias.
                  </div>
                )}
              </div>

              <div
                className="service-order-section"
                style={{
                  padding: 18,
                  borderRadius: 14,
                  backgroundColor: 'var(--dh-surface)',
                  border: '1px solid var(--dh-border)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    marginBottom: 12,
                  }}
                >
                  <h3 style={{ margin: 0 }}>
                    <Package size={18} />
                    Fotos de saída
                  </h3>
                  <small style={{ color: 'var(--dh-text-secondary)' }}>Use na conclusão da OS</small>

                  <button
                    className="partner-secondary-btn"
                    onClick={() => exitFileRef.current?.click()}
                    disabled={exitPhotos.length >= 8}
                  >
                    <ImagePlus size={17} />
                    Adicionar foto
                  </button>
                </div>

                <input
                  ref={exitFileRef}
                  hidden
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(event) => addPhotos(event.target.files, 'exit')}
                />

                {exitPhotos.length > 0 ? (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill,minmax(120px,1fr))',
                      gap: 10,
                    }}
                  >
                    {exitPhotos.map((photo) => (
                      <div key={photo.id}>
                        <img
                          src={photo.preview}
                          alt={photo.label}
                          style={{
                            width: '100%',
                            aspectRatio: 1,
                            objectFit: 'cover',
                            borderRadius: 10,
                          }}
                        />

                        <small>{photo.label} · SAÍDA</small>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    style={{
                      padding: 20,
                      border: '1px dashed var(--dh-border)',
                      borderRadius: 10,
                      opacity: 0.65,
                    }}
                  >
                    Registre fotos finais, entrega e item concluído.
                  </div>
                )}
              </div>
            </div>
          </div>

          <div style={{ marginTop: 22 }}>
            <h3>
              <Package size={18} />
              Peças e produtos utilizados
            </h3>

            <div
              className="service-order-parts-layout"
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'minmax(250px,1fr) 2fr',
                gap: 16,
              }}
            >
              <div>
                <label style={orderLabelStyle}>
                  <span style={{ color: 'var(--dh-text)' }}>Buscar no estoque da filial</span>
                  <input
                    value={productSearch}
                    onChange={(event) => setProductSearch(event.target.value)}
                    placeholder="Digite o nome ou SKU da peça"
                    style={{ ...orderInputStyle }}
                  />
                </label>

                {productSearch.trim() && availableProducts.length === 0 && (
                  <p role="status">Nenhuma peça encontrada nesta filial.</p>
                )}
                {availableProducts.length > 20 && (
                  <p role="status">Mostrando 20 resultados. Refine a pesquisa para encontrar a peça.</p>
                )}
                <div style={{ maxHeight: 300, overflowY: 'auto' }}>
                {availableProducts
                  .slice(0, 20)
                  .map((product) => (
                    <button
                      key={product.id}
                      type="button"
                      onClick={() => {
                        addProduct(product);
                        setProductSearch('');
                      }}
                      disabled={
                        !product.is_service &&
                        product.stock < 1
                      }
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        padding: 10,
                        marginTop: 7,
                        borderRadius: 9,
                        backgroundColor: 'var(--dh-surface)',
                        border: '1px solid var(--dh-border)',
                        color: 'var(--dh-text)',
                      }}
                    >
                      <b>{product.name}</b>

                      <br />

                      <small>
                        {product.sku ? `SKU: ${product.sku} · ` : ''}
                        {product.is_service
                          ? 'Serviço'
                          : `Estoque: ${product.stock}`}{' '}
                        · {money(product.sale_price)}
                      </small>
                    </button>
                  ))}
                </div>
                <section aria-label="Peça manual ou de terceiros" style={{ marginTop: 18 }}>
                  <h4>Peça manual / comprada de terceiros</h4>
                  <p>Informe o custo para a loja e o preço cobrado do cliente. A peça avulsa não movimenta o estoque.</p>
                  <label style={orderLabelStyle}>Descrição da peça<input aria-label="Descrição da peça manual" maxLength={200} value={manualName} onChange={event => setManualName(event.target.value)} style={orderInputStyle} /></label>
                  <label style={orderLabelStyle}>Quantidade<input aria-label="Quantidade da peça manual" type="number" min={1} max={999} step={1} value={manualQuantity} onChange={event => setManualQuantity(event.target.value)} style={orderInputStyle} /></label>
                  <label style={orderLabelStyle}>Custo unitário para a loja (R$)<input aria-label="Custo da peça manual" inputMode="decimal" placeholder="Ex.: 80,00" value={manualCost} onChange={event => setManualCost(event.target.value)} style={orderInputStyle} /></label>
                  <label style={orderLabelStyle}>Preço unitário cobrado (R$)<input aria-label="Preço da peça manual" inputMode="decimal" placeholder="Ex.: 150,00" value={manualPrice} onChange={event => setManualPrice(event.target.value)} style={orderInputStyle} /></label>
                  <button type="button" className="partner-primary-btn" onClick={addManualPart}>Adicionar peça manual</button>
                </section>
              </div>

              <div>
                {items.length > 0 ? (
                  items.map((item) => (
                    <div
                      key={draftItemKey(item)}
                      className="service-order-item-row"
                      style={{
                        display: 'grid',
                        gridTemplateColumns:
                          '1fr 80px 100px 36px',
                        gap: 8,
                        alignItems: 'center',
                        marginBottom: 8,
                      }}
                    >
                      <span>
                        {item.name}

                        <small
                          style={{
                            display: 'block',
                            opacity: 0.6,
                          }}
                        >
                          {!item.product_id ? 'Peça manual / terceiros — sem baixa de estoque' : item.is_service
                            ? 'Serviço'
                            : `Estoque: ${item.stock}`}
                        </small>
                        {!item.product_id && <small style={{ display: 'block' }}>
                          {item.unit_cost === undefined ? 'Custo não informado' : `Custo unitário: ${money(item.unit_cost)}`}
                        </small>}
                      </span>

                      <label className="service-order-item-field"><span>Quantidade</span><input
                        aria-label={`Quantidade de ${item.name}`}
                        type="number"
                        min={1}
                        max={!item.product_id || item.is_service ? 999 : item.stock}
                        value={item.quantity}
                        onChange={(event) => {
                          const value = Number(event.target.value);

                          setItems((current) =>
                            current.map((currentItem) =>
                              draftItemKey(currentItem) === draftItemKey(item)
                                ? {
                                    ...currentItem,
                                    quantity: Math.max(
                                      1,
                                      Math.min(
                                        value,
                                        !currentItem.product_id || currentItem.is_service ? 999 : currentItem.stock
                                      )
                                    ),
                                  }
                                : currentItem
                            )
                          );
                        }}
                        style={{ ...orderInputStyle }}
                      /></label>

                      <label className="service-order-item-field"><span>Preço unitário</span><input
                        aria-label={`Preço unitário de ${item.name}`}
                        type="number"
                        min={0}
                        step="0.01"
                        value={item.unit_price}
                        onChange={(event) => {
                          const value = Number(event.target.value);

                          setItems((current) =>
                            current.map((currentItem) =>
                              draftItemKey(currentItem) === draftItemKey(item)
                                ? {
                                    ...currentItem,
                                    unit_price: value,
                                  }
                                : currentItem
                            )
                          );
                        }}
                        style={{ ...orderInputStyle }}
                      /></label>

                      <button
                        className="partner-icon-btn"
                        aria-label={`Remover ${item.name}`}
                        onClick={() =>
                          removeProduct(
                            draftItemKey(item)
                          )
                        }
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))
                ) : (
                  <div
                    style={{
                      padding: 18,
                      opacity: 0.6,
                    }}
                  >
                    Nenhuma peça adicionada.
                  </div>
                )}
              </div>
            </div>
          </div>

          <div
            style={{
              marginTop: 20,
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 14,
              alignItems: 'end',
              flexWrap: 'wrap',
            }}
          >
            <label style={orderLabelStyle}>
              <span style={{ color: 'var(--dh-text)' }}>Mão de obra</span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={labor}
                onChange={(event) => setLabor(event.target.value)}
                style={{ ...orderInputStyle }}
              />
            </label>

            <div>
              <small>
                Peças: {money(partsTotal)}
              </small>

              <br />

              <b>Total: {money(total)}</b>
            </div>

            <button
              className="partner-primary-btn"
              disabled={saving}
              onClick={saveOrder}
            >
              {saving
                ? 'Salvando...'
                : pendingAttempt ? 'Recuperar OS e anexos' : 'Salvar'}
            </button>
          </div>
          </fieldset>
        </div>
      )}

      {selectedBranchId && <section className="partner-card service-order-list" aria-label="Lista de ordens de serviço">
        {documentError?.scope === attemptScope && <p role="alert">{documentError.message}</p>}
        {exportingOrder && <p role="status">Preparando documento da OS…</p>}
        <div className="service-order-filters">
          <label>
            Buscar OS
            <span className="service-order-search">
              <Search size={18} aria-hidden="true" />
              <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Número, cliente ou equipamento" />
            </span>
          </label>
          <label>Situação
            <select aria-label="Filtrar OS por situação" value={statusFilter} onChange={event => setStatusFilter(event.target.value as ServiceOrderStatus | '')}>
              <option value="">Todas as situações</option>
              {Object.entries(serviceOrderStatusLabels).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          {(search || statusFilter) && <button type="button" className="partner-secondary-btn" onClick={() => { setSearch(''); setStatusFilter(''); }}>Limpar filtros</button>}
        </div>

        {!loadingOrders && !loadError && (filteredOrders.length > 0 ? (
          <ul className="service-order-results">
            {filteredOrders.map(order => {
              const reference = order.os_number || order.id.slice(0, 8);
              const editable = !terminalStatuses.includes(order.status);
              const equipment = [order.equipment_type, order.equipment_identification || order.serial_number].filter(Boolean).join(' · ');
              return (
                <li key={order.id} className="service-order-list-row">
                  <div className="service-order-identity">
                    <small>OS #{reference}</small>
                    <strong>{order.customer_name || 'Sem cliente'}</strong>
                    {equipment && <small>{equipment}</small>}
                  </div>
                  <span className="service-order-status" data-status={order.status}>{serviceOrderStatusLabels[order.status] ?? order.status}</span>
                  <strong className="service-order-total">{money(Number(order.total))}</strong>
                  <div className="service-order-actions">
                    <button type="button" className="module-action-btn" disabled={saving || preparingPhotos} onClick={() => openOrder(order, 'view')}>Abrir OS</button>
                    {editable && <button type="button" className="module-action-btn service-order-mobile-edit" aria-label={'Editar OS #' + reference} disabled={saving || preparingPhotos} onClick={() => openOrder(order, 'edit')}><Pencil size={16} aria-hidden="true" />Editar</button>}
                    <ActionsMenu triggerText="Ações" label={`Ações da OS #${reference}`} disabled={saving || preparingPhotos || Boolean(exportingOrder)} actions={[
                      { label: 'Duplicar', icon: Copy, disabled: open || Boolean(pendingAttempt), run: () => duplicateOrder(order) },
                      ...(editable ? [{
                        label: 'Editar', icon: Pencil, run: () => openOrder(order, 'edit'),
                      }] : []),
                      ...(costAccess && order.status !== 'cancelada' ? [{
                        label: 'Corrigir custos', icon: CircleDollarSign, run: () => openOrder(order, 'cost'),
                      }] : []),
                      { label: 'Imprimir', icon: Printer, run: () => { void exportOrder(order, 'print'); } },
                      { label: 'Baixar PDF', icon: FileDown, run: () => { void exportOrder(order, 'pdf'); } },
                      ...(editable ? [{
                        label: 'Cancelar OS', icon: Ban, danger: true, run: () => openOrder(order, 'cancel'),
                      }] : []),
                    ]} />
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="service-order-empty">
            <ClipboardList size={24} aria-hidden="true" />
            <p>Nenhuma OS encontrada.</p>
            <small>{searchTerm || statusFilter ? 'Altere a busca ou limpe os filtros.' : 'Use Nova OS para registrar o primeiro atendimento desta filial.'}</small>
          </div>
        ))}
      </section>}
    </section>
  );
}
