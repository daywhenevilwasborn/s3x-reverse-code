import { createRoot } from 'react-dom/client';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/eye.css';
import { Eye } from '../components/Eye/Eye';
import { eyeDriver } from '../components/Eye/driver';

eyeDriver.setState('idle');
createRoot(document.getElementById('root')!).render(
  <div style={{ display: 'grid', gap: 24 }}>
    <div style={{ height: 240 }}><Eye size="hero" gaze={{ x: 0.9, y: -0.4 }} /></div>
    <div style={{ width: 400 }}><Eye size="toast" state="alert" /></div>
  </div>,
);
