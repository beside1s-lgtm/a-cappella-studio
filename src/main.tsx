import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { engine } from './audio/engine';
import { setUpInstalledApp } from './pwa';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Default guide SoundFont, fetched in the background after the first render.
engine.autoLoadGuide();

// Desktop install: offline cache (production builds) and files opened with the installed app.
setUpInstalledApp();
