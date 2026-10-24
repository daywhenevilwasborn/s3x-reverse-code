import { contextBridge, ipcRenderer } from 'electron';

/**
 * Preload of the toast window (sandboxed, one file): two one-way signals to the main process.
 * No data comes back and nothing from the page is trusted: the main process knows which toast the
 * sender is and what its click opens.
 */
contextBridge.exposeInMainWorld('toast', {
  click: (): void => ipcRenderer.send('toast:click'),
  dismiss: (): void => ipcRenderer.send('toast:dismiss'),
});
