import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { LandingPage } from './pages/LandingPage';
import { LegalPage } from './pages/LegalPages';
import { CompanyPortal } from './pages/CompanyPortal';
import { PublicVacancyPage } from './pages/PublicVacancyPage';
import { InteractivePitchRoomPage } from './pages/InteractivePitchRoomPage';
import { PublicSalesRoomPage } from './pages/PublicSalesRoomPage';
import { PublicProjectsPortalPage } from './pages/PublicProjectsPortalPage';
import { PublicVacanciesPortalPage } from './pages/PublicVacanciesPortalPage';
import { AdminWhatsAppPage } from './pages/AdminWhatsAppPage';
import './styles.css';

const RootRouter: React.FC = () => {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname || '/');

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname || '/');
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (to: string) => {
    const currentFull = `${window.location.pathname}${window.location.search}`;
    if (to !== currentFull) {
      window.history.pushState({}, '', to);
      setPathname(to);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const normalized = pathname.split('?')[0].replace(/\/+$/, '') || '/';
  const isPitchRoomRoute =
    normalized.startsWith('/pitch-room/') || normalized.startsWith('/projects/');
  const isSalesRoomRoute = normalized.startsWith('/sales-room/');

  const hasPaystackRef =
    typeof window !== 'undefined' &&
    !isPitchRoomRoute &&
    !isSalesRoomRoute &&
    (new URLSearchParams(window.location.search).has('reference') ||
      new URLSearchParams(window.location.search).has('trxref'));

  if (isSalesRoomRoute) {
    const slug = decodeURIComponent(normalized.replace('/sales-room/', '').split('/')[0] || '');
    return <PublicSalesRoomPage slug={slug} onNavigate={navigate} />;
  }

  if (normalized.startsWith('/pitch-room/')) {
    const tokenOrSlug = decodeURIComponent(normalized.replace('/pitch-room/', '').split('/')[0] || '');
    return <InteractivePitchRoomPage tokenOrSlug={tokenOrSlug} onNavigate={navigate} />;
  }
  if (normalized.startsWith('/projects/')) {
    const slug = decodeURIComponent(normalized.replace('/projects/', '').split('/')[0] || '');
    return <InteractivePitchRoomPage tokenOrSlug={slug} onNavigate={navigate} />;
  }
  if (normalized === '/projects') {
    return <PublicProjectsPortalPage onNavigate={navigate} />;
  }
  if (normalized === '/admin-whatsapp') {
    return <AdminWhatsAppPage />;
  }
  if (normalized === '/vacancies') {
    return <PublicVacanciesPortalPage onNavigate={navigate} />;
  }
  if (
    normalized === '/app' ||
    normalized.startsWith('/app/') ||
    normalized === '/hire-agent' ||
    normalized.startsWith('/hire-agent/') ||
    normalized === '/grow-business' ||
    normalized.startsWith('/grow-business/') ||
    hasPaystackRef
  ) {
    return <App />;
  }
  if (normalized.startsWith('/company') || normalized.startsWith('/agent')) {
    return <CompanyPortal pathname={normalized} onNavigate={navigate} />;
  }
  if (normalized.startsWith('/opportunity/')) {
    const vacancyId = normalized.replace('/opportunity/', '').split('/')[0] || '';
    return <PublicVacancyPage vacancyId={vacancyId} onNavigate={navigate} />;
  }
  if (normalized === '/privacy' || normalized === '/privacy-policy') {
    return <LegalPage mode="privacy" onNavigate={navigate} />;
  }
  if (normalized === '/terms' || normalized === '/terms-and-conditions') {
    return <LegalPage mode="terms" onNavigate={navigate} />;
  }
  return <LandingPage onNavigate={navigate} />;
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootRouter />
  </React.StrictMode>,
);
