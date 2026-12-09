import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { reviseMode, wizardMode } from './config/wizard';
import { App } from './ui/App';
import { ReviseApp } from './ui/ReviseApp';
import { WizardApp } from './ui/WizardApp';
import '@fontsource-variable/jetbrains-mono';
import './ui/styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {reviseMode ? <ReviseApp /> : wizardMode ? <WizardApp /> : <App />}
  </StrictMode>,
);
