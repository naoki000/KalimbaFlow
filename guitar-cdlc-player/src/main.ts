import './ui/style.css';
import { h, clear, toast } from './ui/dom';
import { t } from './i18n';
import { settings } from './settings/settings';
import { libraryScreen } from './ui/library';
import { playerScreen } from './ui/player';
import { tunerScreen } from './ui/tuner';
import { inputScreen } from './ui/inputScreen';
import { settingsScreen } from './ui/settingsScreen';
import { setRouteHandler, type Route } from './ui/router';

const root = document.getElementById('app')!;
let cleanup: (() => void) | null = null;
let currentRoute: Route['name'] = 'library';

function navigate(route: Route): void {
  currentRoute = route.name;
  cleanup?.();
  cleanup = null;
  clear(root);
  document.documentElement.lang = settings.get().lang;
  switch (route.name) {
    case 'library':
      cleanup = libraryScreen(root);
      break;
    case 'player':
      cleanup = playerScreen(root, route.song, route.arrangementId);
      break;
    case 'tuner':
      cleanup = tunerScreen(root, route);
      break;
    case 'input':
      cleanup = inputScreen(root, route);
      break;
    case 'settings':
      cleanup = settingsScreen(root);
      break;
  }
}

function checkSupport(): boolean {
  const ok = typeof AudioContext !== 'undefined' || 'webkitAudioContext' in window;
  if (!ok) root.append(h('div', { class: 'pad warn' }, t('noWebAudio')));
  return ok;
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  // A new build took over: reload right away unless the user is mid-song.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    if (currentRoute === 'player') toast(t('updateAvailable'), 6000);
    else {
      reloading = true;
      location.reload();
    }
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    void reg.update();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void reg.update();
    });
  });
}

setRouteHandler(navigate);
if (checkSupport()) navigate({ name: 'library' });
