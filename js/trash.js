/* 🗑 Кошик: видалені дослідження (30 днів) — відновити або видалити назавжди. */
'use strict';

function openTrash() {
  if (purgeTrash()) saveStudies();
  var m = uiModal({ cls: 'trash-dialog', footer: '<span></span><button type="button" class="ui-cancel">Закрити</button>' });
  var render = function() {
    var list = trash.slice().sort(function(a, b) { return String(b.deletedAt).localeCompare(String(a.deletedAt)); });
    var rows = list.map(function(s) {
      var left = trashDaysLeft(s);
      return '<tr data-id="' + escapeHtml(s.id) + '"><td class="id-cell">' + escapeHtml(s.id) + '</td><td>' + escapeHtml(uaDate(s.date)) + '</td>' +
        '<td>' + escapeHtml(s.patientName || '') + '</td><td>' + escapeHtml(s.species || '') + '</td><td>' + escapeHtml(s.owner || '') + '</td>' +
        '<td>' + ((s.pathologies || []).length) + '</td>' +
        '<td>' + (escapeHtml(uaDate(s.deletedAt)) || '—') + '<div class="trash-left' + (left <= 3 ? ' soon' : '') + '">ще ' + pluralN(left, 'день', 'дні', 'днів') + '</div></td>' +
        '<td class="row-btns"><button type="button" class="tr-restore">↩ Відновити</button><button type="button" class="danger tr-forever">Назавжди</button></td></tr>';
    }).join('');
    m.setTitle('🗑 Кошик · ' + list.length);
    m.setBody('<p class="ui-msg">Видалені дослідження зберігаються ' + TRASH_DAYS + ' днів разом із діагнозами й файлом протоколу, потім видаляються остаточно. ' +
      'Відновлення й видалення діють і на інших комп\'ютерах після «💾 Зберегти».</p>' +
      (list.length ? '<div class="trash-wrap"><table class="trash-table"><thead><tr><th>ID</th><th>Дата</th><th>Кличка</th><th>Вид</th><th>Власник</th><th>Діагнозів</th><th>Видалено</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
                   : '<p class="ui-hint">Кошик порожній.</p>'));
  };
  render();
  m.body.addEventListener('click', async function(e) {
    var tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    var id = tr.dataset.id;
    if (e.target.closest('.tr-restore')) {
      if (findStudyById(id)) { uiAlert('У журналі вже є дослідження з ID «' + id + '». Змініть його ID, а потім відновіть це.'); return; }
      restoreFromTrash(id);
      populateBreedFilter(); renderStudiesTable(); renderDetail(); render();
      notify('Дослідження ' + id + ' відновлено.');
    } else if (e.target.closest('.tr-forever')) {
      if (!await requirePassword('остаточного видалення ' + id)) return;
      deleteForever(id);
      renderStudiesTable(); render();
      notify('Дослідження ' + id + ' видалено назавжди.');
    }
  });
}
