/* global __NIMI_APP_SHELL_BOOTSTRAP__ */
import {
  ensureNimiShellMounted,
  getNimiShell,
  isNimiConnectionRequiredResult,
  listenShell,
  requireNimiRuntime
} from '@nimiplatform/app-shell/runtime';
/* global __NIMI_APP_SHELL_BOOTSTRAP__ */
import { installNimiShellRuntimeBridge } from '@nimiplatform/kit/shell/renderer/bridge';
/* global __NIMI_APP_SHELL_BOOTSTRAP__ */
import {
  ASSISTANT_SLOT_ID,
  attachNimiLifecyclePolicy,
  buildApiArchitectMessages,
  createNimiAiArchitect,
  extractRequestDraftFromResponse
} from './ai-architect-core.mjs';

export {
  ASSISTANT_SLOT_ID,
  buildApiArchitectMessages,
  extractRequestDraftFromResponse
};

export const brunoNimiAi = createNimiAiArchitect({
  requireRuntime: requireNimiRuntime,
  isConnectionRequired: isNimiConnectionRequiredResult
});

let shellInitialized = false;

/**
 * Passive, single-mount bootstrap for the Nimi native desktop shell.
 * - Mounts `<nimi-shell>` once as an empty sibling directly in `document.body`.
 * - Never calls `requireNimiRuntime({ silent: false })` or opens Nimi Center on load.
 * - Preserves Bruno's workspace/collections/drafts across transient disconnects.
 */
export function initBrunoNimiShell() {
  if (typeof document === 'undefined') return null;
  if (shellInitialized) {
    return getNimiShell(document);
  }
  shellInitialized = true;

  installNimiShellRuntimeBridge();

  if (
    !document.getElementById('nimi-shell-bootstrap')
    && typeof __NIMI_APP_SHELL_BOOTSTRAP__ !== 'undefined'
  ) {
    const script = document.createElement('script');
    script.id = 'nimi-shell-bootstrap';
    script.type = 'application/json';
    script.textContent = JSON.stringify(__NIMI_APP_SHELL_BOOTSTRAP__);
    (document.head ?? document.documentElement).appendChild(script);
  }

  const shell = ensureNimiShellMounted(document);

  attachNimiLifecyclePolicy(document, {
    onAbortActiveAi: () => brunoNimiAi.abortAllTurns()
  });

  if (typeof window !== 'undefined') {
    window.addEventListener(
      'pagehide',
      () => {
        brunoNimiAi.abortAllTurns();
        getNimiShell(document)?.session?.dispose?.();
      },
      { once: true }
    );

    if (window.ipcRenderer?.on) {
      window.ipcRenderer.on('main:nimi-session-invalidated', () => {
        brunoNimiAi.abortAllTurns();
      });
    }
  }

  void listenShell('nimi.chrome.command', (event) => {
    const commandId = event?.payload?.commandId;
    if (commandId === 'app.nimi-account') {
      getNimiShell(document)?.openCenter({ section: 'account' });
    }
  }).catch(() => undefined);

  return shell;
}
