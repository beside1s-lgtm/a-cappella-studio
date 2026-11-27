import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { engine } from './audio/engine';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Default guide SoundFont, fetched in the background after the first render.
engine.autoLoadGuide();
