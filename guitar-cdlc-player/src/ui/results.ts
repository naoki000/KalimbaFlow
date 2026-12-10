import { h } from './dom';
import { t } from '../i18n';
import { accuracy, judgedCount, type SessionStats } from '../engine/score';
import type { SongRecord } from '../storage/db';
import type { ArrangementInfo, PlayChart } from '../types/song';
import { songHistory } from '../library/library';

export interface ResultData {
  song: SongRecord;
  arrangement: ArrangementInfo;
  chart: PlayChart;
  stats: SessionStats;
  previousBest: number;
  judged: boolean;
}

export function showResults(_root: HTMLElement, d: ResultData, actions: { practice: (a: number, b: number) => void; retry: () => void }): void {
  const st = d.stats;
  const acc = accuracy(st);
  const sheet = h('div', { class: 'sheet' });
  const close = () => sheet.remove();
  const sections = st.sections
    .map((s, i) => ({ ...s, i, acc: s.judged ? s.hits / s.judged : -1 }))
    .filter((s) => s.judged > 0);
  const weakest = [...sections].sort((a, b) => a.acc - b.acc).slice(0, 3);
  const weakChords = Object.entries(st.weakChords).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const weakFrets = Object.entries(st.weakFrets).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const history = h('div', { class: 'small muted' });
  void songHistory(d.song.id).then((hs) => {
    const list = hs.filter((x) => x.arrangementId === d.arrangement.id).sort((a, b) => b.date - a.date).slice(0, 5);
    history.textContent = list.map((x) => `${new Date(x.date).toLocaleDateString()} ${Math.round(x.accuracy * 100)}%`).join(' · ');
  });

  const card = h('div', { class: 'card col' },
    h('h2', { style: 'margin:0' }, `${t('results')} — ${d.song.title} (${d.arrangement.name})`),
    !d.judged ? h('div', { class: 'muted' }, `${t('judge')}: OFF`) : null,
    d.judged
      ? h('div', { class: 'row', style: 'font-size:20px' },
          h('b', { style: 'font-size:44px' }, `${Math.round(acc * 100)}%`),
          h('span', null, `${t('hit')} ${st.hit}`),
          h('span', null, `${t('early')} ${st.early}`),
          h('span', null, `${t('late')} ${st.late}`),
          h('span', null, `${t('partial')} ${st.partial}`),
          h('span', { class: 'bad' }, `${t('miss')} ${st.miss}`),
          h('span', { class: 'muted' }, `${t('unjudged')} ${st.unjudged}`),
          h('span', null, `${t('maxCombo')} ${st.maxCombo}`),
        )
      : null,
    d.judged && judgedCount(st) > 0
      ? h('div', null, acc > d.previousBest ? h('b', { class: 'ok' }, t('newBest')) : `${t('personalBest')}: ${Math.round(d.previousBest * 100)}%`)
      : null,
    sections.length ? h('h3', { style: 'margin:6px 0 0' }, t('sectionAccuracy')) : null,
    sections.length
      ? h('table', { class: 'stats' },
          ...sections.map((s) =>
            h('tr', null,
              h('td', null, s.name),
              h('td', { style: 'width:40%' }, h('div', { class: 'bar' }, h('div', { style: `width:${Math.round(s.acc * 100)}%;background:${s.acc < 0.6 ? '#ff5c7a' : s.acc < 0.85 ? '#ffd166' : '#5cff9d'}` }))),
              h('td', null, `${Math.round(s.acc * 100)}%`),
              h('td', null, h('button', { onclick: () => { close(); actions.practice(s.start, s.end); } }, `⟲ ${t('practiceSection')}`)),
            ),
          ),
        )
      : null,
    weakest.length ? h('div', { class: 'small muted' }, `▼ ${weakest.map((s) => `${s.name} ${Math.round(s.acc * 100)}%`).join(', ')}`) : null,
    weakChords.length ? h('div', null, h('b', null, `${t('weakChords')}: `), weakChords.map(([n, c]) => `${n} ×${c}`).join(', ')) : null,
    weakFrets.length ? h('div', null, h('b', null, `${t('weakFrets')}: `), weakFrets.map(([n, c]) => `${(d.chart.isBass ? 4 : 6) - Number(n.split(':')[0])}:${n.split(':')[1]} ×${c}`).join(', ')) : null,
    h('div', null, h('b', null, `${t('history')}: `), history),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => { close(); actions.retry(); } }, `↻ ${t('restart')}`),
      h('span', { class: 'spacer' }),
      h('button', { onclick: close }, t('close')),
    ),
  );
  sheet.append(card);
  document.body.append(sheet);
}
