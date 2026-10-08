import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { I18nProvider } from './lib/i18n';
import { SosMonitorProvider } from './hooks/useSosMonitor';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <SosMonitorProvider>
        <App />
      </SosMonitorProvider>
    </I18nProvider>
  </StrictMode>,
);
