import type { LucideIcon } from 'lucide-react';
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

export type PartnerMobileSection = 'cadastros' | 'gestao' | 'vender' | 'catalogo' | 'ajustes';
export type PartnerMobileDestination = { id: PartnerMobileSection; label: string; icon: LucideIcon };

export type PartnerMobileItem = {
  id: string;
  label: string;
  detail?: string;
  icon: LucideIcon;
  badge?: ReactNode;
  disabled?: boolean;
} & ({ onClick: () => void; href?: never } | { href: string; onClick?: never });

export function PartnerMobileMenu({ groups }: { groups: readonly PartnerMobileItem[][] }) {
  const directory = useRef<HTMLDivElement>(null);
  useEffect(() => { directory.current?.focus({ preventScroll: true }); }, []);
  return <div className="partner-mobile-menu" id="partner-mobile-sections" ref={directory} tabIndex={-1}>
    {groups.some(group => group.length) ? groups.filter(group => group.length).map(group => (
      <ul className="partner-mobile-menu-list" key={group[0].id}>
        {group.map(({ id, label, detail, icon: Icon, badge, href, onClick, disabled }) => {
          const content = <>
            <span className="partner-mobile-menu-icon"><Icon size={20} aria-hidden="true" /></span>
            <span className="partner-mobile-menu-text"><strong>{label}</strong>{detail && <small>{detail}</small>}</span>
            {badge}
            <ChevronRight className="partner-mobile-menu-chevron" size={18} aria-hidden="true" />
          </>;
          return <li key={id}>
            {href ? <a className="partner-mobile-menu-item" href={href} target="_blank" rel="noreferrer">{content}</a>
              : <button type="button" className="partner-mobile-menu-item" onClick={onClick} disabled={disabled}>{content}</button>}
          </li>;
        })}
      </ul>
    )) : <p role="status">Nenhuma opção disponível para este acesso.</p>}
  </div>;
}

export function PartnerMobileNavigation({ sections, active, open, canSell, onSelect }: {
  sections: readonly PartnerMobileDestination[];
  active?: PartnerMobileSection;
  open: PartnerMobileSection | null;
  canSell: boolean;
  onSelect: (section: PartnerMobileSection) => void;
}) {
  return <nav className="partner-mobile-navigation" aria-label="Navegação principal">
    {sections.map(({ id, label, icon: Icon }) => <button key={id} type="button"
      aria-current={active === id ? 'page' : undefined}
      aria-expanded={id === 'vender' ? undefined : open === id}
      aria-controls={open === id ? 'partner-mobile-sections' : undefined}
      disabled={id === 'vender' && !canSell}
      onClick={() => onSelect(id)}>
      <Icon size={21} aria-hidden="true" />
      <span>{label}</span>
    </button>)}
  </nav>;
}
