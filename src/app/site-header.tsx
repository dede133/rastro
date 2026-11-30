import Link from 'next/link';
export function SiteHeader() {return <header className="site-header"><Link href="/" className="wordmark">Rastro</Link><nav aria-label="Navegación principal"><Link href="/">Explorar pérdidas</Link><Link href="/perdidas/nueva">Publicar pérdida</Link></nav></header>;}
