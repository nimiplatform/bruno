const NIMI_SESSION_INVALIDATED_CHANNEL = 'main:nimi-session-invalidated';

function normalizeInvalidationReason(cause) {
  const raw = typeof cause?.reasonCode === 'string' ? cause.reasonCode.trim() : '';
  return raw || 'session-invalid';
}

/**
 * Unconditional desktop host bridge for `registerNimiElectronAppBridge({ onSessionInvalidated })`.
 * - Never inspects or retains state based on `cause.retryable`.
 * - Delivers invalidation immediately once the renderer has loaded, or buffers until `did-finish-load`.
 * - Leaves saved Bruno collections, environments, and user workspace files untouched.
 */
function createNimiSessionInvalidationBridge({ getMainWindow, onMainReset } = {}) {
  let rendererReady = false;
  let pendingPayload = null;
  let invalidationCount = 0;

  const dispatchToRenderer = (payload) => {
    const mainWindow = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (mainWindow?.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(NIMI_SESSION_INVALIDATED_CHANNEL, payload);
      return true;
    }
    return false;
  };

  const onSessionInvalidated = (cause) => {
    invalidationCount += 1;
    const payload = {
      reasonCode: normalizeInvalidationReason(cause)
    };

    try {
      onMainReset?.(payload);
    } catch (error) {
      console.error('[bruno-nimi] Failed to reset main-process Nimi state on session invalidation:', error);
    }

    if (rendererReady && dispatchToRenderer(payload)) {
      pendingPayload = null;
      return payload;
    }

    pendingPayload = payload;
    return payload;
  };

  const markRendererReady = () => {
    rendererReady = true;
    if (pendingPayload) {
      const payload = pendingPayload;
      if (dispatchToRenderer(payload)) {
        pendingPayload = null;
      }
    }
  };

  const markRendererReloading = () => {
    rendererReady = false;
  };

  return {
    onSessionInvalidated,
    markRendererReady,
    markRendererReloading,
    getInvalidationCount: () => invalidationCount,
    hasPendingInvalidation: () => pendingPayload !== null
  };
}

module.exports = {
  NIMI_SESSION_INVALIDATED_CHANNEL,
  createNimiSessionInvalidationBridge
};
