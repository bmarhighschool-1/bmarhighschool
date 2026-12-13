import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initFirebaseRuntime } from './lib/firebase.ts';

void initFirebaseRuntime().then(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});
