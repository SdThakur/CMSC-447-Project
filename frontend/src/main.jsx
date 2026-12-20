import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/archivo/wdth.css';
import App from './App';
import { initAnnouncer } from './ui/announce';
import { PageBoundary } from './ui/PageBoundary';
import './ui/ui.css';
import { applyTheme, watchSystemTheme } from './utils/theme';

applyTheme();
watchSystemTheme();
initAnnouncer();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <PageBoundary name="PunchList" fullScreen>
      <App />
    </PageBoundary>
  </React.StrictMode>
);
