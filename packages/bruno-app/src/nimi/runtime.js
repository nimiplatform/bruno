/* global __NIMI_APP_SHELL_BOOTSTRAP__ */
import {
  ensureNimiShellMounted,
  getNimiShell,
  isNimiConnectionRequiredResult,
  listenShell,
  requireNimiRuntime
} from '@nimiplatform/app-shell/runtime';
import { installNimiShellRuntimeBridge } from '@nimiplatform/kit/shell/renderer/bridge';
import {
  ASSISTANT_SLOT_ID,
  NIMI_REVOCATION_REASON_CODES,
  buildApiArchitectMessages,
  createNimiAiArchitect,
  createNimiLifecycleController,
  extractRequestDraftFromResponse
} from './ai-architect-core.mjs';

export {
  ASSISTANT_SLOT_ID,
  NIMI_REVOCATION_REASON_CODES,
  buildApiArchitectMessages,
  extractRequestDraftFromResponse
};

export const brunoNimiAi = createNimiAiArchitect({
  requireRuntime: requireNimiRuntime,
  isConnectionRequired: isNimiConnectionRequiredResult
});

let shellInitialized = false;
let lifecycleController = null;
const privateSessionResetListeners = new Set();

export function getBrunoNimiLifecycleState() {
  return lifecycleController?.getState() ?? null;
}

export function subscribeBrunoNimiPrivateSessionReset(listener) {
  if (typeof listener !== 'function') return () => {};
  privateSessionResetListeners.add(listener);
  return () => {
    privateSessionResetListeners.delete(listener);
  };
}

function notifyPrivateSessionReset() {
  for (const listener of [...privateSessionResetListeners]) {
    try {
      listener();
    } catch {
      // Best-effort UI isolation reset on sign-out/revocation/view switch.
    }
  }
}

/**
 * Passive, single-mount bootstrap for the Nimi native desktop shell.
 * - Mounts `<nimi-shell>` once as an empty sibling directly in `document.body`.
 * - Never calls `requireNimiRuntime({ silent: false })` or opens Nimi Center on load.
 * - Preserves Bruno's workspace/collections/drafts across all Nimi lifecycle transitions.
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

  lifecycleController = createNimiLifecycleController(shell ?? document, {
    getSnapshot: () => getNimiShell(document)?.snapshot ?? null,
    onAbortActiveAi: () => brunoNimiAi.abortAllTurns(),
    onClearPrivateCache: notifyPrivateSessionReset
  });

  let unsubSessionInvalidated = null;
  let unlistenChromeCommand = null;

  if (typeof window !== 'undefined') {
    if (window.ipcRenderer?.on) {
      unsubSessionInvalidated = window.ipcRenderer.on('main:nimi-session-invalidated', (cause) => {
        lifecycleController?.handleHostSessionInvalidated(cause);
      });
    }

    window.addEventListener(
      'pagehide',
      () => {
        unsubSessionInvalidated?.();
        unlistenChromeCommand?.();
        lifecycleController?.detach();
        brunoNimiAi.abortAllTurns();
        getNimiShell(document)?.session?.dispose?.();
      },
      { once: true }
    );
  }

  void listenShell('nimi.chrome.command', (event) => {
    const commandId = event?.payload?.commandId;
    if (commandId === 'app.nimi-account') {
      getNimiShell(document)?.openCenter({ section: 'account' });
    }
  })
    .then((unlisten) => {
      unlistenChromeCommand = typeof unlisten === 'function' ? unlisten : null;
    })
    .catch(() => undefined);

  return shell;
}
