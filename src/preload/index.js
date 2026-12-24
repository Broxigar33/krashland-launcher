const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('krash', {
  config: {
    get: () => ipcRenderer.invoke('config:get')
  },
  youtube: {
    list: (force) => ipcRenderer.invoke('youtube:list', force)
  },
  server: {
    check: (host, port) => ipcRenderer.invoke('server:check', host, port)
  },
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    close: () => ipcRenderer.send('window:close'),
    maximizeToggle: () => ipcRenderer.send('window:maximize-toggle')
  },
  store: {
    get: (key) => ipcRenderer.invoke('store:get', key),
    set: (key, value) => ipcRenderer.invoke('store:set', key, value),
    delete: (key) => ipcRenderer.invoke('store:delete', key)
  },
  game: {
    chooseFolder: () => ipcRenderer.invoke('game:chooseFolder'),
    sync: (opts) => ipcRenderer.invoke('game:sync', opts),
    checkVersion: () => ipcRenderer.invoke('game:checkVersion'),
    onSyncProgress: (callback) => {
      const handler = (_e, progress) => callback(progress)
      ipcRenderer.on('game:sync-progress', handler)
      return () => ipcRenderer.removeListener('game:sync-progress', handler)
    },
    onConfirmDownload: (callback) => {
      const handler = (_e, plan) => callback(plan)
      ipcRenderer.on('game:confirm-download', handler)
      return () => ipcRenderer.removeListener('game:confirm-download', handler)
    },
    replyConfirmDownload: (accepted) => ipcRenderer.send('game:confirm-download-reply', accepted),
    play: () => ipcRenderer.invoke('game:play'),
    onVerifyStatus: (callback) => {
      const handler = (_e, status) => callback(status)
      ipcRenderer.on('verify:status', handler)
      return () => ipcRenderer.removeListener('verify:status', handler)
    },
    findObsolete: () => ipcRenderer.invoke('game:findObsolete'),
    deleteObsolete: (files) => ipcRenderer.invoke('game:deleteObsolete', files),
    openLogs: () => ipcRenderer.invoke('game:openLogs'),
    diagnostic: () => ipcRenderer.invoke('game:diagnostic'),
    clearCache: () => ipcRenderer.invoke('game:clearCache'),
    onPlayWait: (callback) => {
      const handler = (_e, info) => callback(info)
      ipcRenderer.on('game:play-wait', handler)
      return () => ipcRenderer.removeListener('game:play-wait', handler)
    }
  },
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    onStatus: (callback) => {
      const handler = (_e, status) => callback(status)
      ipcRenderer.on('update:status', handler)
      return () => ipcRenderer.removeListener('update:status', handler)
    }
  }
})
