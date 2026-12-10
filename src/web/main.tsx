// Spec 410 — Harness Web entry. Krypton opens `/session/<token>`; the token is
// kept in this origin's localStorage (port-scoped, so loopback-app pages and
// lane artifacts on :8765 cannot read it — ADR 0032) and dropped from the URL.

// Spec 414: the desktop's own sheets, in src/styles/index.css order — the layer
// statement first, the reset, the materials, the key caps, the harness shell —
// then the sheets of the desktop parts the page copies (the rest arrive with
// the component modules that import them), this page's layout, and the
// unlayered light-scheme sheet last. No loopback-kit (Binance) sheet.
import '../styles/layers.css';
import '../styles/base.css';
import '../styles/materials.css';
import '../styles/kbd.css';
import '../styles/harness-shared.css';
import '../acp/components/lane-rail/lane-rail.css';
import '../acp/components/rail-entry/rail-entry.css';
import '../acp/components/lane-head/lane-head.css';
import '../acp/components/lane-shell/lane-shell.css';
import '../acp/components/composer/composer.css';
import '../acp/components/composer-meta/composer-meta.css';
import '../acp/components/draft-line/draft-line.css';
import '../acp/components/staging-strip/staging-strip.css';
import '../acp/components/decision-composer/decision-composer.css';
import '../acp/components/question-row/question-row.css';
import './web.css';
import '../styles/theme-scheme.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { sessionFromPath, storeSession } from './api';
import { HarnessWebApp } from './app';

const token = sessionFromPath(location.pathname);
if (token) {
  storeSession(token);
  history.replaceState(null, '', '/');
}

const host = document.getElementById('harness-web') ?? document.body.appendChild(document.createElement('div'));
host.replaceChildren();
createRoot(host).render(
  <StrictMode>
    <HarnessWebApp />
  </StrictMode>,
);
