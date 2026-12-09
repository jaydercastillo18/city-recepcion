import Link from 'next/link';
import { House, Ellipsis, PackageSearch, ScanLine } from 'lucide-react';
import CityBrand from '@/components/layout/city-brand';
import './industrial-reception.css';

export function IndustrialHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return <header className="industrial-header">
    <div className="industrial-brand"><CityBrand /></div>
    <div className="min-w-0">
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
  </header>;
}

type Area = 'home' | 'scan' | 'products' | 'more';
type NavAction = string | (() => void);

export function IndustrialNav({ current, scan, products, more }: {
  current: Area; scan?: NavAction; products?: NavAction; more?: NavAction;
}) {
  const areas = [
    { key: 'home', label: 'Inicio', icon: House, action: '/recepcion' },
    { key: 'scan', label: 'Escanear', icon: ScanLine, action: scan },
    { key: 'products', label: 'Productos', icon: PackageSearch, action: products },
    { key: 'more', label: 'Más', icon: Ellipsis, action: more },
  ];

  return <nav className="industrial-nav" aria-label="Navegación de almacén">
    {areas.map(({ key, label, icon: Icon, action }) => {
      const contents = <><Icon size={21} aria-hidden="true" /><span>{label}</span></>;
      const active = current === key;
      return typeof action === 'string'
        ? <Link key={key} href={action} prefetch={false} aria-current={active ? 'page' : undefined}>{contents}</Link>
        : <button key={key} type="button" onClick={action} disabled={!action}
            aria-current={active ? 'page' : undefined}>{contents}</button>;
    })}
  </nav>;
}
