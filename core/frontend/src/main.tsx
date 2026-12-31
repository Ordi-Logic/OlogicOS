import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './themes/themes.css';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { detectLocale, setLocaleLoader } from './i18n';
import { loadModuleLocales } from './registry';
import App from './App';
import { registerPwa } from './pwa/register';
import { recoverFromMissingChunk } from './pwa/version';
import { installRegionalFormats } from './i18n/regional';
import { watchGlobalErrors } from './errorReport';

setLocaleLoader(loadModuleLocales);
registerPwa();
// Après un nouveau build, un fragment pas encore chargé n'existe plus.
window.addEventListener('vite:preloadError', () => void recoverFromMissingChunk());
installRegionalFormats();
watchGlobalErrors();
const client = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

const render = () => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}><App /></QueryClientProvider>
  </StrictMode>,
);
// Les traductions des modules précèdent le premier rendu ; si elles échouent, l'interface du cœur s'affiche quand même.
void loadModuleLocales(detectLocale())
  .catch((e) => console.warn('[i18n] traductions des modules indisponibles', e))
  .finally(render);
