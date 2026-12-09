import { $, h, bus, toast } from './util.js';
import { api } from './api.js';

let word = null;

export async function syncVocabScopes() {
  const { vocabCollections } = await api.settings();
  for (const id of ['#pr-scope', '#vb-scope']) {
    const select = $(id);
    const value = select.value;
    select.replaceChildren(
      ...[['song', '当前歌曲'], ['all', '全部歌曲'], ['starred', '收藏的单词'], ['mistakes', '错题本'], ['studied', '学过的词'],
        ...(id === '#vb-scope' ? [['excluded', '已移除的词（恢复）']] : [])]
        .map(([value, text]) => h('option', { value, text })),
      ...vocabCollections.map(c => h('option', { value: `collection:${c.id}`, text: `词库：${c.name}` })));
    select.value = [...select.options].some(o => o.value === value) ? value : 'all';
  }
}

function renderChoices(collections, selected) {
  $('#wl-list').replaceChildren(...collections.map(c => h('label', { class: 'chk' },
    h('input', { type: 'checkbox', value: c.id, checked: selected.has(c.id) }), c.name)));
  $('#wl-empty').hidden = collections.length > 0;
}

export async function openWordCollections(entry) {
  const { vocabCollections, vocabNotes } = await api.settings();
  word = entry;
  const note = vocabNotes[entry.t] || entry;
  $('#wl-title').textContent = `收藏 / 选择词库：${entry.t}`;
  $('#wl-star').checked = note.starred || !note.collectionIds?.length;
  renderChoices(vocabCollections, new Set(note.collectionIds || []));
  $('#wl-status').textContent = '';
  $('#dlg-word-lists').showModal();
}

export function openNewCollection() {
  $('#wl-name').value = '';
  $('#wl-new-status').textContent = '';
  $('#dlg-new-word-list').showModal();
  $('#wl-name').focus();
}

async function createCollection() {
  $('#wl-create').disabled = true;
  try {
    const collection = await api.createVocabCollection($('#wl-name').value);
    await syncVocabScopes();
    if ($('#dlg-word-lists').open) {
      const selected = new Set([...$('#wl-list').querySelectorAll('input:checked')].map(el => el.value));
      selected.add(collection.id);
      renderChoices((await api.settings()).vocabCollections, selected);
    }
    $('#dlg-new-word-list').close();
  } catch (error) {
    $('#wl-new-status').textContent = error.message;
  } finally {
    $('#wl-create').disabled = false;
  }
}

async function saveWord() {
  if (!word) return;
  $('#wl-save').disabled = true;
  try {
    const collectionIds = [...$('#wl-list').querySelectorAll('input:checked')].map(el => el.value);
    const starred = $('#wl-star').checked || collectionIds.length > 0;
    await api.saveVocabNotes([{ surface: word.t, kana: word.k, romaji: word.r, collectionIds, starred }]);
    Object.assign(word, { collectionIds, starred });
    $('#dlg-word-lists').close();
    bus.emit('vocab:notes-changed');
  } catch (error) {
    $('#wl-status').textContent = `保存失败：${error.message}`;
  } finally {
    $('#wl-save').disabled = false;
  }
}

export function initVocabLists() {
  $('#wl-close').addEventListener('click', () => $('#dlg-word-lists').close());
  $('#wl-new-close').addEventListener('click', () => $('#dlg-new-word-list').close());
  $('#wl-new').addEventListener('click', openNewCollection);
  $('#wl-create').addEventListener('click', createCollection);
  $('#wl-save').addEventListener('click', saveWord);
  $('#wl-name').addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && !ev.isComposing && !$('#wl-create').disabled) { ev.preventDefault(); createCollection(); }
  });
  bus.on('vocab:collections-changed', () => syncVocabScopes().catch(error => toast(error.message, { error: true })));
  bus.on('cloud:config-applied', () => {
    syncVocabScopes().then(() => bus.emit('vocab:notes-changed'))
      .catch(error => toast(`词库同步失败：${error.message}`, { error: true }));
  });
}
