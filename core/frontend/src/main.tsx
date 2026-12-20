import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './themes/themes.css';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import './i18n';
import { registerModuleLocales } from './registry';
import App from './App';
import { registerPwa } from './pwa/register';
import { installRegionalFormats } from './i18n/regional';

registerModuleLocales();
registerPwa();
installRegionalFormats();
const client = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}><App /></QueryClientProvider>
  </StrictMode>,
);
