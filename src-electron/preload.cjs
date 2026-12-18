const { ipcRenderer, contextBridge, webUtils, shell } = require('electron');
const { installNimiElectronRuntimeBridge } = require('@nimiplatform/kit/shell/electron/preload-cjs');

// Install Nimi supervised Electron Runtime bridge first.
installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });

const isPlaywright = typeof process !== 'undefined' && process.env && process.env.PLAYWRIGHT === 'true';
contextBridge.exposeInMainWorld('isPlaywright', isPlaywright);
contextBridge.exposeInMainWorld('isBenchmarkBuild', false);

contextBridge.exposeInMainWorld('ipcRenderer', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  on: (channel, handler) => {
    // Deliberately strip event as it includes `sender`.
    const subscription = (_event, ...args) => {
      const safeArgs = args && args.length ? args : [];
      handler(...safeArgs);
    };
    ipcRenderer.on(channel, subscription);
    return () => {
      ipcRenderer.removeListener(channel, subscription);
    };
  },
  getFilePath(file) {
    return webUtils.getPathForFile(file);
  },
  openExternal: (url) => (/^(https?|mailto):/i.test(url)
    ? shell.openExternal(url)
    : Promise.reject(new Error('Blocked URL scheme')))
});
