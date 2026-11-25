import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/inter/200.css';
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/geist-mono/300.css';
import '@fontsource/geist-mono/400.css';
import '@fontsource/geist-mono/500.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/ui.css';
import './styles/eye.css';
import './styles/screens.css';
import './styles/skin.css';
import './styles/chrome.css';
import { App } from './App';
import { OverlayApp } from './OverlayApp';
import { IS_OVERLAY } from './lib/channel';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      {IS_OVERLAY ? <OverlayApp /> : <App />}
    </StrictMode>,
  );
}
