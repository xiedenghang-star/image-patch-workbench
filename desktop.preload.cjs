const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('patchDesktop', true);
contextBridge.exposeInMainWorld('patchSaveProject', (url, name) => ipcRenderer.invoke('patch:save-project', url, name));
