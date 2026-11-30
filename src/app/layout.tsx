import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import { SiteHeader } from './site-header';

export const metadata: Metadata = {
  title: 'Rastro',
  description: 'Proyecto de plataforma para animales perdidos, encontrados y avistados.',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="es"><body><a href="#main" className="skip-link">Saltar al contenido</a><SiteHeader />{children}</body></html>;
}
