import { h, clear, fmtTime, select, toast } from './dom';
import { t } from '../i18n';
import { navigate } from './router';
import { deleteSong, importFiles, listSongs, songHistory, updateSong, type ImportProgress } from '../library/library';
import { tuningName } from '../audio/notes';
import type { SongRecord } from '../storage/db';
import type { ArrangementKind } from '../types/song';
import { accuracy } from '../engine/score';

type Sort = 'recent' | 'imported' | 'title' | 'artist' | 'score';
const state = { q: '', tuning: '', part: '' as '' | ArrangementKind, favOnly: false, sort: 'imported' as Sort };

const badge = (k: ArrangementKind) => {
  const map: Record<ArrangementKind, [string, string]> = { lead: ['L', 'l'], rhythm: ['R', 'r'], bass: ['B', 'b'], combo: ['C', 'c'], other: ['?', ''] };
  const [txt, cls] = map[k];
  return h('span', { class: `badge ${cls}` }, txt);
};

export function songTuning(s: SongRecord): string {
  const a = s.arrangements.find((x) => x.kind !== 'bass') ?? s.arrangements[0];
  return a ? tuningName(a.tuning, a.kind === 'bass') + (a.capo > 0 ? ` capo ${a.capo}` : '') : '';
}

export function libraryScreen(root: HTMLElement): () => void {
  const urls: string[] = [];
  const fileInput = h('input', { type: 'file', multiple: true, style: 'display:none' });
  const progress = h('div', { class: 'col pad', style: 'display:none' });
  const grid = h('div', { class: 'grid' });
  const tuningSel = h('select');
  let songs: SongRecord[] = [];

  const render = () => {
    urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    clear(grid);
    const q = state.q.toLowerCase();
    let list = songs.filter((s) => (!q || s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q)) && (!state.tuning || songTuning(s) === state.tuning) && (!state.part || s.arrangements.some((a) => a.kind === state.part)) && (!state.favOnly || s.favorite));
    const best = (s: SongRecord) => Math.max(0, ...Object.values(s.bestAccuracy));
    list = list.sort((a, b) =>
      state.sort === 'title' ? a.title.localeCompare(b.title) : state.sort === 'artist' ? a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title) : state.sort === 'recent' ? b.lastPlayed - a.lastPlayed : state.sort === 'score' ? best(b) - best(a) : b.importedAt - a.importedAt,
    );
    if (songs.length === 0) grid.append(h('div', { class: 'pad muted' }, t('noSongs'), h('br'), h('span', { class: 'small' }, t('importHint'))));
    for (const s of list) {
      let art: HTMLElement = h('div', { class: 'noart' });
      if (s.art) {
        const u = URL.createObjectURL(s.art);
        urls.push(u);
        art = h('img', { src: u, alt: '' });
      }
      const fav = h('div', { class: 'fav', onclick: async (e: Event) => {
        e.stopPropagation();
        s.favorite = !s.favorite;
        await updateSong(s.id, { favorite: s.favorite });
        render();
      } }, s.favorite ? '★' : '☆');
      const b = best(s);
      grid.append(
        h('div', { class: 'card song', onclick: () => details(s) },
          art, fav,
          h('div', { class: 'title' }, s.title),
          h('div', null, s.artist),
          h('div', { class: 'small muted' }, `${fmtTime(s.duration)} · ${songTuning(s)}`),
          h('div', null, ...s.arrangements.map((a) => badge(a.kind))),
          h('div', { class: 'small muted' }, `${t('lastPlayed')}: ${s.lastPlayed ? new Date(s.lastPlayed).toLocaleDateString() : t('never')}${b ? ` · ${t('best')} ${Math.round(b * 100)}%` : ''}`),
        ),
      );
    }
  };

  const reload = async () => {
    songs = await listSongs();
    const tunings = [...new Set(songs.map(songTuning))].sort();
    clear(tuningSel);
    tuningSel.append(h('option', { value: '' }, t('allTunings')), ...tunings.map((x) => h('option', { value: x }, x)));
    tuningSel.value = state.tuning;
    render();
  };
  tuningSel.addEventListener('change', () => {
    state.tuning = tuningSel.value;
    render();
  });

  const details = async (s: SongRecord) => {
    const hist = (await songHistory(s.id)).sort((a, b) => b.date - a.date).slice(0, 8);
    const sheet = h('div', { class: 'sheet', onclick: (e: Event) => e.target === sheet && sheet.remove() });
    const card = h('div', { class: 'card col' },
      h('h2', { style: 'margin:0' }, s.title),
      h('div', null, `${s.artist}${s.album ? ` — ${s.album}` : ''}${s.year ? ` (${s.year})` : ''}`),
      h('div', { class: 'small muted' }, `${fmtTime(s.duration)} · ${s.fileName} · ${s.platform.toUpperCase()}`),
      ...s.arrangements.map((a) =>
        h('div', { class: 'row' },
          badge(a.kind),
          h('b', null, a.name),
          h('span', { class: 'muted' }, `${tuningName(a.tuning, a.kind === 'bass')}${a.capo ? ` · capo ${a.capo}` : ''}${a.bonus ? ' · bonus' : ''}`),
          h('span', { class: 'muted small' }, s.bestAccuracy[a.id] ? `${t('best')} ${Math.round(s.bestAccuracy[a.id] * 100)}%` : ''),
          h('span', { class: 'spacer' }),
          h('button', { onclick: () => navigate({ name: 'tuner', tuning: a.tuning, capo: a.capo, isBass: a.kind === 'bass', centOffset: a.centOffset, back: { name: 'library' } }) }, t('tuner')),
          h('button', { class: 'primary', onclick: () => { sheet.remove(); navigate({ name: 'player', song: s, arrangementId: a.id }); } }, t('play')),
        ),
      ),
      hist.length ? h('h3', { style: 'margin:8px 0 0' }, t('history')) : null,
      ...hist.map((x) => h('div', { class: 'small muted' }, `${new Date(x.date).toLocaleString()} · ${s.arrangements.find((a) => a.id === x.arrangementId)?.name ?? ''} · ${Math.round(accuracy(x.stats) * 100)}% · ${x.score} · ${Math.round(x.rate * 100)}% speed`)),
      h('div', { class: 'row' },
        h('button', { class: 'danger', onclick: async () => {
          if (!confirm(t('deleteConfirm'))) return;
          await deleteSong(s);
          sheet.remove();
          await reload();
        } }, t('delete')),
        h('span', { class: 'spacer' }),
        h('button', { onclick: () => sheet.remove() }, t('close')),
      ),
    );
    sheet.append(card);
    document.body.append(sheet);
  };

  fileInput.addEventListener('change', async () => {
    const files = [...(fileInput.files ?? [])];
    fileInput.value = '';
    if (!files.length) return;
    progress.style.display = '';
    clear(progress);
    const rows = files.map((f) => h('div', { class: 'small' }, `${f.name}: …`));
    progress.append(h('b', null, `${t('importing')} (${files.length})`), ...rows);
    await importFiles(files, (p: ImportProgress) => {
      const label = p.stage === 'done' ? `✔ ${p.songs?.join(', ')}` : p.stage === 'duplicate' ? `↺ ${t('duplicate')}` : p.stage === 'error' ? `✖ ${t('error')}: ${p.message}` : `${p.stage}…`;
      rows[p.index].textContent = `${p.fileName}: ${label}`;
      rows[p.index].className = p.stage === 'error' ? 'small bad' : p.stage === 'done' ? 'small ok' : 'small';
    });
    progress.append(h('button', { onclick: () => (progress.style.display = 'none') }, t('close')));
    toast(t('done'));
    await reload();
  });

  const search = h('input', { type: 'search', placeholder: t('search'), value: state.q });
  search.addEventListener('input', () => {
    state.q = search.value;
    render();
  });
  const favBtn = h('button', { class: state.favOnly ? 'active' : '', onclick: () => {
    state.favOnly = !state.favOnly;
    favBtn.className = state.favOnly ? 'active' : '';
    render();
  } }, `★ ${t('favorites')}`);

  root.append(
    h('div', { class: 'topbar' },
      h('h1', null, t('appName')),
      h('button', { class: 'primary', onclick: () => fileInput.click() }, `＋ ${t('import')}`),
      search,
      tuningSel,
      select<'' | ArrangementKind>([['', t('allArrangements')], ['lead', 'Lead'], ['rhythm', 'Rhythm'], ['bass', 'Bass'], ['combo', 'Combo']], state.part, (v) => { state.part = v; render(); }),
      favBtn,
      select<Sort>([['imported', t('sortImported')], ['recent', t('sortRecent')], ['title', t('sortTitle')], ['artist', t('sortArtist')], ['score', t('sortScore')]], state.sort, (v) => { state.sort = v; render(); }),
      h('span', { class: 'spacer' }),
      h('button', { onclick: () => navigate({ name: 'tuner', back: { name: 'library' } }) }, t('tuner')),
      h('button', { onclick: () => navigate({ name: 'input', back: { name: 'library' } }) }, `🎤 ${t('input')}`),
      h('button', { onclick: () => navigate({ name: 'settings' }) }, '⚙'),
    ),
    fileInput,
    h('div', { class: 'screen' }, progress, grid),
  );
  void reload();
  return () => urls.forEach((u) => URL.revokeObjectURL(u));
}
