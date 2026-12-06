// Spec 410 — Harness Web entry. Krypton opens `/session/<token>`; the token is
// kept in this origin's localStorage (port-scoped, so loopback-app pages and
// lane artifacts on :8765 cannot read it — ADR 0032) and dropped from the URL.

import '../loopback/styles/base.css';
// Spec 412: the shell rules the desktop rows sit in and the material tokens
// (spec 366). Each row component imports its own sheet.
import '../styles/harness-shared.css';
import '../styles/materials.css';
import './web.css';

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
