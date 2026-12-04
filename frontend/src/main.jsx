import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './auth';
import { ToastProvider, ConfirmProvider } from './ui';
import { IS_DEMO, startDemo, DemoBadge } from './demo';
import App from './App';
import './styles.css';

const rootEl = document.getElementById('root');
const basename = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';

function render() {
  createRoot(rootEl).render(
    <StrictMode>
      <BrowserRouter basename={basename}>
        <ToastProvider>
          <ConfirmProvider>
            <AuthProvider>
              <App />
            </AuthProvider>
          </ConfirmProvider>
        </ToastProvider>
      </BrowserRouter>
      {IS_DEMO && <DemoBadge />}
    </StrictMode>,
  );
}

function bootMessage(text, isError = false) {
  rootEl.innerHTML = '';
  const box = document.createElement('div');
  box.className = `boot-screen${isError ? ' boot-error' : ''}`;
  const mark = document.createElement('div');
  mark.className = 'brand-mark';
  mark.textContent = 'F';
  const p = document.createElement('p');
  p.textContent = text;
  box.append(mark, p);
  rootEl.append(box);
}

if (IS_DEMO) {
  bootMessage('正在準備展示環境…（第一次開啟約需幾秒）');
  startDemo().then(render, (err) => bootMessage(err.message, true));
} else {
  render();
}
