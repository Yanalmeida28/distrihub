import { jsPDF } from 'jspdf';
import type { PartnerCustomer, ServiceOrder, ServiceOrderItem } from '../types';
import type { ReceiptDetails } from './salePrint';
import { renderServiceOrderDocument } from './serviceOrderPrint';

export async function downloadServiceOrderPdf(order: ServiceOrder, items: ServiceOrderItem[], details?: ReceiptDetails, customer?: PartnerCustomer) {
  const doc = document.implementation.createHTMLDocument();
  renderServiceOrderDocument(doc, order, items, details, customer);
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  pdf.setProperties({ title: doc.title, creator: 'DistriHub' });
  let y = 14;

  function paragraph(text: string, size = 10, bold = false) {
    const clean = Array.from(text).filter(character =>
      character.charCodeAt(0) >= 32 || ['\n', '\r', '\t'].includes(character)).join('').trim();
    if (!clean) return;
    pdf.setFont('helvetica', bold ? 'bold' : 'normal');
    pdf.setFontSize(size);
    const lineHeight = size * 0.46;
    for (const line of pdf.splitTextToSize(clean, 182) as string[]) {
      if (y + lineHeight > 281) { pdf.addPage(); y = 14; }
      pdf.text(line, 14, y);
      y += lineHeight;
    }
    y += 2;
  }

  async function addLogo(url: string) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) return;
      const bitmap = await createImageBitmap(await response.blob());
      try {
        const scale = Math.min(1, 600 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        if (!context) return;
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const width = Math.min(48, 22 * canvas.width / canvas.height);
        const height = width * canvas.height / canvas.width;
        pdf.addImage(canvas.toDataURL('image/png'), 'PNG', (210 - width) / 2, y, width, height);
        y += height + 5;
      } finally { bitmap.close(); }
    } catch {
      // An unavailable store logo must not block delivery of the saved order.
    }
  }

  for (const node of Array.from(doc.body.children)) {
    const tag = node.tagName;
    if (tag === 'IMG') {
      await addLogo((node as HTMLImageElement).src);
    } else if (tag === 'TABLE') {
      if (node.classList.contains('checklists')) {
        for (const row of Array.from(node.querySelectorAll('h3, p'))) paragraph(row.textContent ?? '', 10, row.tagName === 'H3');
      } else {
        for (const row of Array.from((node as HTMLTableElement).rows)) {
          paragraph(Array.from(row.cells, cell => cell.textContent ?? '').join(' · '), 10, row.parentElement?.tagName === 'THEAD');
        }
      }
    } else if (node.classList.contains('signatures')) {
      for (const label of node.children) {
        if (y > 256) { pdf.addPage(); y = 14; }
        y += 9;
        paragraph('__________________________________');
        paragraph(label.textContent ?? '');
      }
    } else {
      const heading = tag === 'H1' || tag === 'H2';
      if (heading && y > 260) { pdf.addPage(); y = 14; }
      paragraph(node.textContent ?? '', tag === 'H1' ? 17 : heading ? 13 : 10, heading);
    }
  }
  const reference = (order.os_number || order.id.slice(0, 8)).replace(/[^a-zA-Z0-9_-]/g, '') || 'ordem';
  await pdf.save(`OS-${reference}.pdf`, { returnPromise: true });
}
