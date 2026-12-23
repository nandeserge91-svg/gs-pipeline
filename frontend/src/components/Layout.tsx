import { ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { 
  LogOut, 
  LayoutDashboard, 
  ShoppingCart, 
  Users, 
  Truck, 
  BarChart3,
  Phone,
  MessageCircle,
  Package,
  Warehouse,
  TrendingUp,
  History,
  Database,
  CheckCircle,
  Eye,
  Zap,
  Menu,
  X,
  DollarSign,
  ClipboardCheck,
  Bell,
  Calendar,
  Settings,
  Radio,
  UserCheck
} from 'lucide-react';
import './Layout.css';
import { WhatsAppShortcut } from '@/pages/common/WhatsAppInbox';
import { useAuthStore } from '@/store/authStore';

interface LayoutProps {
  children: ReactNode;
}

export default function Layout({ children }: LayoutProps) {
  const { user, logout } = useAuthStore();
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const getNavigationItems = () => {
    switch (user?.role) {
      case 'ADMIN':
        return [
          { icon: LayoutDashboard, label: 'Dashboard', path: '/admin' },
          { icon: Phone, label: 'À appeler', path: '/admin/to-call' },
          { icon: Calendar, label: 'RDV Programmés', path: '/admin/rdv' },
          { icon: ShoppingCart, label: 'Commandes', path: '/admin/orders' },
          { icon: CheckCircle, label: 'Commandes validées', path: '/admin/validated' },
          { icon: Zap, label: 'Expéditions & EXPRESS', path: '/admin/expeditions' },
          { icon: Bell, label: 'EXPRESS - En agence', path: '/admin/express-agence' },
          { icon: Users, label: 'Utilisateurs', path: '/admin/users' },
          { icon: UserCheck, label: 'Présences & Absences', path: '/admin/attendance' },
          { icon: Truck, label: 'Gestion des Tournées', path: '/admin/tournees' },
          { icon: ClipboardCheck, label: 'Point journalier', path: '/admin/point-journalier' },
          { icon: TrendingUp, label: 'Listes de livraison', path: '/admin/deliveries' },
          { icon: Warehouse, label: 'Livraisons en Cours', path: '/admin/livraisons-en-cours' },
          { icon: Package, label: 'Gestion des Produits', path: '/admin/products' },
          { icon: History, label: 'Historique Mouvements', path: '/admin/movements' },
          { icon: Database, label: 'Base Clients', path: '/admin/database' },
          { icon: Eye, label: 'Supervision Appelants', path: '/admin/supervision' },
          { icon: BarChart3, label: 'Statistiques', path: '/admin/stats' },
          { icon: Package, label: 'Stats par Produit', path: '/admin/product-stats' },
          { icon: DollarSign, label: 'Comptabilité', path: '/admin/accounting' },
          { icon: Settings, label: 'Paramètres SMS', path: '/admin/sms-settings' },
          { icon: Radio, label: 'Suivi Meta', path: '/admin/meta-settings' },
        ];
      case 'GESTIONNAIRE':
        return [
          { icon: LayoutDashboard, label: 'Dashboard', path: '/gestionnaire' },
          { icon: Phone, label: 'À appeler', path: '/gestionnaire/to-call' },
          { icon: Calendar, label: 'RDV Programmés', path: '/gestionnaire/rdv' },
          { icon: ShoppingCart, label: 'Toutes les commandes', path: '/gestionnaire/all-orders' },
          { icon: CheckCircle, label: 'Commandes validées', path: '/gestionnaire/validated' },
          { icon: Zap, label: 'Expéditions & EXPRESS', path: '/gestionnaire/expeditions' },
          { icon: Bell, label: 'EXPRESS - En agence', path: '/gestionnaire/express-agence' },
          { icon: Warehouse, label: 'Gestion des tournées', path: '/gestionnaire/tournees' },
          { icon: ClipboardCheck, label: 'Point journalier', path: '/gestionnaire/point-journalier' },
          { icon: Truck, label: 'Livraisons', path: '/gestionnaire/deliveries' },
          { icon: Package, label: 'Livraisons en Cours', path: '/gestionnaire/livraisons-en-cours' },
          { icon: Users, label: 'Utilisateurs', path: '/gestionnaire/users' },
          { icon: UserCheck, label: 'Présences & Absences', path: '/gestionnaire/attendance' },
          { icon: Database, label: 'Base Clients', path: '/gestionnaire/database' },
          { icon: Eye, label: 'Supervision Appelants', path: '/gestionnaire/supervision' },
          { icon: BarChart3, label: 'Statistiques', path: '/gestionnaire/stats' },
        ];
      case 'GESTIONNAIRE_STOCK':
        return [
          { icon: LayoutDashboard, label: 'Dashboard', path: '/stock' },
          { icon: Truck, label: 'Tournées', path: '/stock/tournees' },
          { icon: Zap, label: 'Expéditions & EXPRESS', path: '/stock/expeditions' },
          { icon: TrendingUp, label: 'Listes de livraison', path: '/stock/deliveries' },
          { icon: Warehouse, label: 'Livraisons en Cours', path: '/stock/livraisons-en-cours' },
          { icon: Package, label: 'Produits', path: '/stock/products' },
          { icon: History, label: 'Mouvements', path: '/stock/movements' },
          { icon: Database, label: 'Base Clients', path: '/stock/database' },
        ];
      case 'APPELANT':
        return [
          { icon: LayoutDashboard, label: 'Dashboard', path: '/appelant' },
          { icon: Phone, label: 'À appeler', path: '/appelant/orders' },
          { icon: Calendar, label: 'RDV Programmés', path: '/appelant/rdv' },
          { icon: ShoppingCart, label: 'Toutes les commandes', path: '/appelant/all-orders' },
          { icon: Zap, label: 'Expéditions & EXPRESS', path: '/appelant/expeditions' },
          { icon: Bell, label: 'EXPRESS - En agence', path: '/appelant/express-agence' },
          { icon: CheckCircle, label: 'Mes commandes traitées', path: '/appelant/processed' },
          { icon: Database, label: 'Base Clients', path: '/appelant/database' },
          { icon: Eye, label: 'Performance des Appelants', path: '/appelant/supervision' },
          { icon: BarChart3, label: 'Mes statistiques', path: '/appelant/stats' },
        ];
      case 'LIVREUR':
        return [
          { icon: LayoutDashboard, label: 'Dashboard', path: '/livreur' },
          { icon: Package, label: 'Mes livraisons', path: '/livreur/deliveries' },
          { icon: Truck, label: 'Mes Expéditions', path: '/livreur/expeditions' },
          { icon: History, label: 'Mon Historique', path: '/livreur/history' },
          { icon: BarChart3, label: 'Mes statistiques', path: '/livreur/stats' },
        ];
      default:
        return [];
    }
  };

  const navigationItems = getNavigationItems();
  const canChat = import.meta.env.VITE_WHATSAPP_WEB !== 'false' && (user?.role === 'ADMIN' || user?.role === 'APPELANT');
  if (canChat) {
    const item = { icon: MessageCircle, label: 'WhatsApp', path: '/whatsapp' };
    if (import.meta.env.VITE_INBOX_ONLY === 'true') navigationItems.splice(0, navigationItems.length, item);
    else navigationItems.splice(2, 0, item);
  }
  const roleLabel =
    user?.role === 'ADMIN' ? 'Administration' :
    user?.role === 'GESTIONNAIRE' ? 'Gestion' :
    user?.role === 'GESTIONNAIRE_STOCK' ? 'Gestion de Stock' :
    user?.role === 'APPELANT' ? 'Appels' :
    user?.role === 'LIVREUR' ? 'Livraisons' : '';

  const activeLink = useRef<HTMLAnchorElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    activeLink.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [location.pathname, isMobileMenuOpen]);

  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const desktop = window.matchMedia('(min-width: 1024px)');
    const hide = () => setIsMobileMenuOpen(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        hide();
        toggle.current?.focus();
      }
    };
    close.current?.focus();
    desktop.addEventListener('change', hide);
    document.addEventListener('keydown', escape);
    return () => {
      desktop.removeEventListener('change', hide);
      document.removeEventListener('keydown', escape);
    };
  }, [isMobileMenuOpen]);

  const identity = (
    <div className="ag-brand">
      <img src="/af-mark.svg" width="37" height="37" alt="" />
      <div><strong>AFGestion</strong><small>{roleLabel}</small></div>
    </div>
  );

  return (
    <div className={isMobileMenuOpen ? 'ag-app ag-menu-open' : 'ag-app'}>
      <header className="ag-mobile-bar">
        {identity}
        <button type="button" ref={toggle} onClick={() => setIsMobileMenuOpen(true)}
          aria-label="Ouvrir le menu" aria-controls="ag-sidebar" aria-expanded={isMobileMenuOpen}>
          <Menu size={22} />
        </button>
      </header>
      {isMobileMenuOpen && <div className="ag-backdrop" onClick={() => setIsMobileMenuOpen(false)} />}
      <aside id="ag-sidebar" className="ag-sidebar">
        <div className="ag-masthead">
          {identity}
          <button type="button" className="ag-close" ref={close} onClick={() => {
            setIsMobileMenuOpen(false);
            toggle.current?.focus();
          }} aria-label="Fermer le menu"><X size={20} /></button>
        </div>
        <nav aria-label="Navigation principale">
          {navigationItems.map(({ icon: Icon, path, label }) => {
            const isActive = location.pathname === path;
            const separate = navigationItems.length > 9 && /\/(tournees|database|sms-settings)$/.test(path);
            return (
              <Link key={path} to={path} onClick={() => setIsMobileMenuOpen(false)}
                ref={isActive ? activeLink : undefined}
                aria-current={isActive ? 'page' : undefined}
                className={separate ? 'ag-section-link' : undefined}>
                <Icon size={17} strokeWidth={isActive ? 2.45 : 2} aria-hidden="true" />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>
        <footer>
          <div className="ag-account">
            <span aria-hidden="true">{user?.prenom?.[0]}{user?.nom?.[0]}</span>
            <div>
              <strong>{user?.prenom} {user?.nom}</strong>
              <small title={user?.email}>{user?.email}</small>
            </div>
          </div>
          <button type="button" onClick={logout}><LogOut size={16} />Déconnexion</button>
        </footer>
      </aside>
      <main className="ag-content">{children}</main>
      {canChat && !/^\/whatsapp\/?$/i.test(location.pathname) && <WhatsAppShortcut key={user.id} />}
    </div>
  );
}

