import { h, select, slider, toast, download } from './dom';
import { t } from '../i18n';
import { navigate } from './router';
import { settings, defaultSettings, type Lang } from '../settings/settings';
import { requestPersistence, storageInfo, db } from '../storage/db';
import { exportBackup, importBackup } from '../library/library';

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

export function settingsScreen(root: HTMLElement): () => void {
  const s = settings.get();
  const storage = h('div', { class: 'col' }, t('loading'));
  const renderStorage = async () => {
    const info = await storageInfo();
    storage.replaceChildren(
      h('div', null, `${mb(info.usage)} / ${info.quota ? mb(info.quota) : '?'}`),
      h('div', { class: info.persisted ? 'ok' : 'warn small' }, info.persisted ? t('persisted') : t('notPersisted')),
      !info.persisted && info.persistSupported
        ? h('button', { onclick: async () => { toast(String(await requestPersistence())); void renderStorage(); } }, t('requestPersist'))
        : '',
    );
  };
  const restoreInput = h('input', { type: 'file', style: 'display:none' });
  restoreInput.addEventListener('change', async () => {
    const f = restoreInput.files?.[0];
    if (!f) return;
    try {
      const r = await importBackup(await f.text());
      toast(`${t('done')} (${r.history})`);
      navigate({ name: 'settings' });
    } catch (e) {
      toast(`${t('error')}: ${(e as Error).message}`);
    }
  });

  root.append(
    h('div', { class: 'topbar' }, h('button', { onclick: () => navigate({ name: 'library' }) }, `‹ ${t('back')}`), h('h1', null, t('settings'))),
    h('div', { class: 'screen pad col' },
      h('div', { class: 'card col' },
        h('label', { class: 'row' }, h('b', null, t('language')), select<Lang>([['ja', '日本語'], ['en', 'English']], s.lang, (v) => { settings.update({ lang: v }); navigate({ name: 'settings' }); })),
        slider(t('a4'), 430, 450, 0.5, s.a4, (v) => settings.update({ a4: v }), (v) => `${v}`),
        slider(t('outputOffset'), -200, 400, 5, s.outputOffsetMs, (v) => settings.update({ outputOffsetMs: v }), (v) => `${v}`),
        slider(t('visualOffset'), -200, 200, 5, s.visualOffsetMs, (v) => settings.update({ visualOffsetMs: v }), (v) => `${v}`),
        h('button', { onclick: () => navigate({ name: 'input', back: { name: 'settings' } }) }, `🎤 ${t('input')} / ${t('calibrate')}`),
      ),
      h('div', { class: 'card col' }, h('b', null, t('storage')), storage),
      h('div', { class: 'card row' },
        h('button', { onclick: async () => download(await exportBackup(), `guitar-cdlc-player-backup-${new Date().toISOString().slice(0, 10)}.json`) }, t('backup')),
        h('button', { onclick: () => restoreInput.click() }, t('restore')),
        restoreInput,
        h('span', { class: 'spacer' }),
        h('button', { class: 'danger', onclick: async () => {
          if (!confirm(t('clearConfirm'))) return;
          await db.clear('songs');
          await db.clear('files');
          await db.clear('history');
          settings.replace(defaultSettings());
          navigate({ name: 'library' });
        } }, t('clearAll')),
      ),
      h('div', { class: 'card col small' },
        h('b', null, t('licenses')),
        h('div', null, 'Guitar CDLC Player — MIT License. Not affiliated with or endorsed by Ubisoft. No game assets are included; only play CDLC you are entitled to use.'),
        h('div', null, 'vgmstream (WebAssembly build, ISC License) © vgmstream contributors — WEM audio decoding.'),
        h('div', null, 'three.js (MIT) © three.js authors · fflate (MIT) © Arjun Barrett.'),
        h('div', null, 'PSARC/SNG format knowledge: Rocksmith2014.NET (MIT), psarcjs (MIT), Rocksmith Custom Song Toolkit community documentation.'),
        h('div', { class: 'muted' }, 'Audio, CDLC files, and microphone input never leave this device.'),
      ),
    ),
  );
  void renderStorage();
  return () => {};
}
