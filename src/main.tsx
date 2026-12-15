import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import { initFirebaseRuntime } from './lib/firebase.ts';

registerSW({ immediate: true });

void initFirebaseRuntime().then(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});
