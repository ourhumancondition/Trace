import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import './index.css';

// Register Service Worker so Mac & Android work 100% offline once loaded
registerSW({
  immediate: true,
  onOfflineReady() {
    console.info('WireTrace is cached and ready for offline use.');
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
