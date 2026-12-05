'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
  'state:get', 'catalog:get',
  'svc:add', 'svc:update', 'svc:remove', 'svc:reorder', 'svc:activate', 'svc:nav', 'svc:clear',
  'svc:sleep', 'svc:sleepAll', 'perf:get',
  'native:focus', 'native:info',
  'update:check', 'update:install', 'native:update-check',
  'history:get', 'history:clear',
  'dnd:set', 'overlay:set', 'settings:set',
  'lock:set', 'lock:remove', 'lock:now', 'lock:unlock'
]);
const LISTEN = new Set(['state', 'palette']);

contextBridge.exposeInMainWorld('api', {
  invoke(channel, ...args) {
    if (!INVOKE.has(channel)) return Promise.reject(new Error('Saluran tidak diizinkan: ' + channel));
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, cb) {
    if (!LISTEN.has(channel)) throw new Error('Saluran tidak diizinkan: ' + channel);
    const fn = (_e, ...a) => cb(...a);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  }
});
