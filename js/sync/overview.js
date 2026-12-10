(function () {
  'use strict';
  var CT_ = window.__ctSync || (window.__ctSync = {});

  // ── Оглядові аркуші «Дослідження» (тварини з діагнозами в згорнутих групах) і «Діагнози» (плоский, для фільтрів) ──
  var FMT_VERSION = 'v13';
  var OVERVIEW_CHUNK = window.CT_OVERVIEW_CHUNK || 1500;   // рядків в одному updateCells
  var STUDY_COLS = ['ID', 'Дата', 'Кличка', 'Вид', 'Порода', 'Вік', 'Вага, кг', 'Стать', 'Власник', 'Ділянки тіла', 'Контраст', 'Діагнози', 'Локалізація', 'Примітки', 'Висновок', 'Протокол', 'Лікар', 'Дата заповнення', 'Тип', 'Опис рентгенограми'];
  var STUDY_W = [80, 92, 110, 80, 150, 70, 70, 110, 150, 150, 130, 320, 200, 240, 260, 90, 170, 140, 80, 320];
  var DX_COLS = ['ID', 'Дата', 'Кличка', 'Вид', 'Порода', 'Власник', '№', 'Діагноз', 'Локалізація', 'Примітки', 'Джерело', 'Протокол'];
  var DX_W = [80, 92, 110, 80, 150, 150, 50, 300, 220, 260, 170, 90];
  function rgb(hex) { var n = parseInt(hex.slice(1), 16); return { red: (n >> 16 & 255) / 255, green: (n >> 8 & 255) / 255, blue: (n & 255) / 255 }; }
  function dateSerial(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
    return m ? Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000) : null;
  }
  function plDx(n) {
    var a = n % 10, b = n % 100;
    return n + ' ' + (a === 1 && b !== 11 ? 'діагноз' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'діагнози' : 'діагнозів');
  }
  // Клітинка для updateCells: рядок, число, дата або посилання «Відкрити».
  function cell(v) {
    if (v === null || v === undefined || v === '') return {};
    if (typeof v === 'number') return { userEnteredValue: { numberValue: v } };
    if (typeof v === 'object' && v.link) return { userEnteredValue: { stringValue: v.text }, textFormatRuns: [{ startIndex: 0, format: { link: { uri: v.link } } }] };
    return { userEnteredValue: { stringValue: String(v) } };
  }
  function rowData(arr) { return { values: arr.map(cell) }; }
  function sortedStudies() {
    return (window.studies || []).slice().sort(function (a, b) {
      var da = a.date || '', db = b.date || '';
      if (da !== db) return da < db ? 1 : -1;
      return String(b.id).localeCompare(String(a.id), 'uk', { numeric: true });
    });
  }
  function overviewData() {
    var st = [STUDY_COLS], dx = [DX_COLS], groups = []; // groups: [id, startRow, endRow) у 0-індексах
    sortedStudies().forEach(function (s) {
      var p = (s.pathologies || []).filter(function (x) { return x && x.diagnosis; });
      var pf = s.protocolFile, link = pf && pf.docUrl ? { link: pf.docUrl, text: 'Відкрити' } : '';
      var w = parseFloat(String(s.weight || '').replace(',', '.'));
      var date = dateSerial(s.date);
      st.push([s.id, date !== null ? date : (s.date || ''), s.patientName || '', s.species || '', s.breed || '', s.age || '', isFinite(w) && w > 0 ? w : '',
               s.sex || '', s.owner || '', (s.bodyParts || []).join(', '), s.withContrast ? (s.contrastType || 'так') : '—',
               p.length ? '▸ ' + plDx(p.length) + ': ' + p.map(function (x) { return x.diagnosis; }).join(', ') : 'без діагнозів', '', '', s.conclusion || '', link, s.doctor || '', s.protocolCreated ? String(s.protocolCreated).slice(0, 10) : '',
               s.modality === 'xray' ? 'Рентген' : s.modality === 'dysplasia' ? 'Дисплазія' : 'КТ',
               s.modality === 'xray' && s.xray ? (s.xray.description || '') : s.modality === 'dysplasia' && typeof dysSummary === 'function' ? dysSummary(s) : '']);
      if (p.length) {
        var start = st.length;
        p.forEach(function (x) { st.push(['', '', '', '', '', '', '', '', '', '', '', (x.source === 'gemini' ? '• ✨ ' : '• ') + x.diagnosis, x.location || '', x.notes || '', '', '', '', '', '', '']); });
        groups.push([s.id, start, st.length]);
      }
      p.forEach(function (x, i) {
        dx.push([s.id, date !== null ? date : (s.date || ''), s.patientName || '', s.species || '', s.breed || '', s.owner || '',
                 x.shortId || ('D-' + (i + 1)), x.diagnosis, x.location || '', x.notes || '',
                 x.source === 'gemini' ? '✨ Gemini' + (x.aiModel ? ' · ' + x.aiModel : '') : 'Лікар', link]);
      });
    });
    return { studies: st, dx: dx, groups: groups };
  }
  function formatRequests(sid, sidDx, sidGm, sidPc, sidLn) {
    var R = [];
    var hdr = { userEnteredFormat: { backgroundColor: rgb('#185fa5'), textFormat: { foregroundColor: rgb('#ffffff'), bold: true }, verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP' } };
    [[sid, STUDY_W], [sidDx, DX_W]].forEach(function (t) {
      var id = t[0], widths = t[1];
      R.push({ updateSheetProperties: { properties: { sheetId: id, gridProperties: { frozenRowCount: 1, frozenColumnCount: 1, rowGroupControlAfter: false } },
                                        fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount,gridProperties.rowGroupControlAfter' } });
      R.push({ repeatCell: { range: { sheetId: id, startRowIndex: 1 }, cell: { userEnteredFormat: { verticalAlignment: 'TOP', wrapStrategy: 'CLIP' } },
                             fields: 'userEnteredFormat(verticalAlignment,wrapStrategy)' } });
      R.push({ repeatCell: { range: { sheetId: id, startRowIndex: 0, endRowIndex: 1, endColumnIndex: widths.length }, cell: hdr,
                             fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)' } });
      R.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 34 }, fields: 'pixelSize' } });
      widths.forEach(function (px, c) {
        R.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
      });
      // ID — моноширинний синій; дата — дд.мм.рррр
      R.push({ repeatCell: { range: { sheetId: id, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 },
                             cell: { userEnteredFormat: { textFormat: { fontFamily: 'Roboto Mono', bold: true, foregroundColor: rgb('#185fa5') } } }, fields: 'userEnteredFormat.textFormat' } });
      R.push({ repeatCell: { range: { sheetId: id, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 },
                             cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd.mm.yyyy' }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } });
      R.push({ addProtectedRange: { protectedRange: { range: { sheetId: id }, warningOnly: true,
        description: 'Аркуш заповнюється автоматично з «Журналу КТ». Ручні зміни зникнуть після наступного «Зберегти» — редагуйте дані на сайті.' } } });
    });
    // «Дослідження»: вага числом; рядок тварини — жирний на блакитному тлі; контраст — бірюзовий; «без діагнозів» — сірий
    R.push({ repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: 6, endColumnIndex: 7 },
                           cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '0.##' }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } });
    R.push({ repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: 11, endColumnIndex: 15 },
                           cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy' } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: STUDY_COLS.length }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=$A2<>""' }] }, format: { backgroundColor: rgb('#eef4fb'), textFormat: { bold: true } } } } } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 11 }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=LEN($K2)>1' }] }, format: { backgroundColor: rgb('#9fe1cb'), textFormat: { foregroundColor: rgb('#085041') } } } } } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sid, startRowIndex: 1, startColumnIndex: 11, endColumnIndex: 12 }],
      booleanRule: { condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: 'без діагнозів' }] }, format: { textFormat: { foregroundColor: rgb('#8a939c'), italic: true } } } } } });
    // «Діагнози»: смуги по дослідженнях, «Джерело» Gemini — фіолетове, фільтри в заголовку
    R.push({ repeatCell: { range: { sheetId: sidDx, startRowIndex: 1, startColumnIndex: 8, endColumnIndex: 10 },
                           cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy' } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidDx, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: DX_COLS.length }],
      booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=ISEVEN(COUNTUNIQUE($A$2:$A2))' }] }, format: { backgroundColor: rgb('#f3f5f7') } } } } });
    R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidDx, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 11 }],
      booleanRule: { condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: '✨' }] }, format: { backgroundColor: rgb('#eeedfe'), textFormat: { foregroundColor: rgb('#3c3489') } } } } } });
    R.push({ setBasicFilter: { filter: { range: { sheetId: sidDx, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: DX_COLS.length } } } });
    if (sidGm !== undefined) {   // аркуш «Gemini»: лише заголовок, ширини й попередження
      R.push({ repeatCell: { range: { sheetId: sidGm, startRowIndex: 0, endRowIndex: 1, endColumnIndex: CT_.GEMINI_HEADERS.length }, cell: hdr,
                             fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)' } });
      [160, 100, 190, 80, 80, 200, 150].forEach(function (px, c) {
        R.push({ updateDimensionProperties: { range: { sheetId: sidGm, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
      });
      R.push({ addProtectedRange: { protectedRange: { range: { sheetId: sidGm }, warningOnly: true,
        description: 'Лічильник Gemini заповнюється автоматично з «Журналу КТ» — не редагуйте, інакше ліміти на сайті рахуватимуться неправильно.' } } });
    }
    if (sidLn !== undefined) {   // аркуш «Навчання»: заголовок, ширини, фільтр, попередження
      R.push({ repeatCell: { range: { sheetId: sidLn, startRowIndex: 0, endRowIndex: 1, endColumnIndex: CT_.LEARN_HEADERS.length }, cell: hdr,
                             fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)' } });
      R.push({ updateSheetProperties: { properties: { sheetId: sidLn, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } });
      [160, 60, 80, 70, 130, 260, 180, 150, 130, 420, 110].forEach(function (px, c) {
        R.push({ updateDimensionProperties: { range: { sheetId: sidLn, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
      });
      [['прийнято', '#e1f5ee', '#085041'], ['відхилено', '#fcebeb', '#791f1f'], ['видалено лікарем', '#fcebeb', '#791f1f'], ['додано лікарем', '#faeeda', '#633806']].forEach(function (x) {
        R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidLn, startRowIndex: 1, startColumnIndex: 4, endColumnIndex: 5 }],
          booleanRule: { condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: x[0] }] }, format: { backgroundColor: rgb(x[1]), textFormat: { foregroundColor: rgb(x[2]) } } } } } });
      });
      R.push({ setBasicFilter: { filter: { range: { sheetId: sidLn, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: CT_.LEARN_HEADERS.length } } } });
      R.push({ addProtectedRange: { protectedRange: { range: { sheetId: sidLn }, warningOnly: true,
        description: 'Навчання Gemini заповнюється автоматично з «Журналу КТ» — не редагуйте.' } } });
    }
    if (sidPc !== undefined) {   // аркуш «Кеш протоколів»
      R.push({ repeatCell: { range: { sheetId: sidPc, startRowIndex: 0, endRowIndex: 1, endColumnIndex: CT_.PCACHE_HEADERS.length }, cell: hdr,
                             fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)' } });
      [160, 120, 150, 120, 160, 420, 120].forEach(function (px, c) {
        R.push({ updateDimensionProperties: { range: { sheetId: sidPc, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
      });
      R.push({ repeatCell: { range: { sheetId: sidPc, startRowIndex: 1, startColumnIndex: 5, endColumnIndex: 6 },
                             cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat(wrapStrategy,verticalAlignment)' } });
      R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidPc, startRowIndex: 1, startColumnIndex: 3, endColumnIndex: 4 }],
        booleanRule: { condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: 'Gemini' }] }, format: { backgroundColor: rgb('#eeedfe'), textFormat: { foregroundColor: rgb('#3c3489') } } } } } });
      R.push({ addConditionalFormatRule: { index: 0, rule: { ranges: [{ sheetId: sidPc, startRowIndex: 1, startColumnIndex: 3, endColumnIndex: 4 }],
        booleanRule: { condition: { type: 'TEXT_STARTS_WITH', values: [{ userEnteredValue: 'Лікар' }] }, format: { backgroundColor: rgb('#eaf3de'), textFormat: { foregroundColor: rgb('#27500a') } } } } } });
      R.push({ addProtectedRange: { protectedRange: { range: { sheetId: sidPc }, warningOnly: true,
        description: 'Кеш протоколів заповнюється автоматично з «Журналу КТ». Видалений рядок означає, що протокол знову піде в Gemini.' } } });
    }
    return R;
  }
  async function writeOverview(tok) {
    var ss = CT_.S.meta.ss;
    var info = await CT_.gapi(tok, 'GET', CT_.EP.sheets + '/spreadsheets/' + ss, { query: { fields: 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),rowGroups)' } });
    var byTitle = {};
    (info.sheets || []).forEach(function (sh) { byTitle[sh.properties.title] = sh; });
    var shS = byTitle[CT_.TAB_STUDIES], shD = byTitle[CT_.TAB_DX];
    if (!shS || !shD) throw new Error('У таблиці немає аркушів «' + CT_.TAB_STUDIES + '» / «' + CT_.TAB_DX + '»');
    var sid = shS.properties.sheetId, sidDx = shD.properties.sheetId;
    var d = overviewData();
    var shG = byTitle[CT_.TAB_GEMINI], sidGm = shG ? shG.properties.sheetId : undefined;
    var shP = byTitle[CT_.TAB_PCACHE], sidPc = shP ? shP.properties.sheetId : undefined;
    var shL = byTitle[CT_.TAB_LEARN], sidLn = shL ? shL.properties.sheetId : undefined;
    var fmtKey = FMT_VERSION + ':' + ss + ':' + sid + ':' + sidDx + ':' + sidGm + ':' + sidPc + ':' + sidLn;
    var ovHash = CT_.hashStr(ss + JSON.stringify(d));
    if (CT_.S.meta.ovHash === ovHash && CT_.S.meta.fmt === fmtKey) { CT_.S.meta.ovPending = false; CT_.saveState(); return 'unchanged'; }
    // Які тварини були розгорнуті — лишаємо розгорнутими
    var layout = CT_.S.meta.grpLayout || {}, expanded = {};
    (shS.rowGroups || []).forEach(function (g) { if (!g.collapsed && layout[g.range.startIndex]) expanded[layout[g.range.startIndex]] = 1; });
    var R = [];
    (shS.rowGroups || []).slice().sort(function (a, b) { return (b.depth || 1) - (a.depth || 1); }).forEach(function (g) {
      R.push({ deleteDimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g.range.startIndex, endIndex: g.range.endIndex } } });
    });
    // Великі журнали пишемо частинами: один запит Sheets API не має бути надто важким.
    var chunks = [];
    [[shS, d.studies, STUDY_COLS.length], [shD, d.dx, DX_COLS.length]].forEach(function (t) {
      var gp = t[0].properties.gridProperties || {}, id = t[0].properties.sheetId;
      var needRows = t[1].length + 50, needCols = t[2];
      if ((gp.rowCount || 0) < needRows) R.push({ appendDimension: { sheetId: id, dimension: 'ROWS', length: needRows - (gp.rowCount || 0) } });
      if ((gp.columnCount || 0) < needCols) R.push({ appendDimension: { sheetId: id, dimension: 'COLUMNS', length: needCols - (gp.columnCount || 0) } });
      var rows = Math.max(gp.rowCount || 0, needRows);
      R.push({ updateDimensionProperties: { range: { sheetId: id, dimension: 'ROWS', startIndex: 1, endIndex: rows }, properties: { hiddenByUser: false }, fields: 'hiddenByUser' } });
      R.push({ updateCells: { range: { sheetId: id, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: Math.max(gp.columnCount || 0, needCols) }, fields: 'userEnteredValue,textFormatRuns' } });
      for (var i = 0; i < t[1].length; i += OVERVIEW_CHUNK) {
        chunks.push({ updateCells: { start: { sheetId: id, rowIndex: i, columnIndex: 0 }, rows: t[1].slice(i, i + OVERVIEW_CHUNK).map(rowData), fields: 'userEnteredValue,textFormatRuns' } });
      }
    });
    // перша частина йде разом з очищенням, решта — окремими запитами
    if (chunks.length) R.push(chunks.shift());
    await CT_.gapi(tok, 'POST', CT_.EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: R } });
    while (chunks.length) await CT_.gapi(tok, 'POST', CT_.EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: chunks.splice(0, 2) } });
    R = [];
    var newLayout = {};
    d.groups.forEach(function (g) {
      R.push({ addDimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g[1], endIndex: g[2] } } });
      newLayout[g[1]] = g[0];
    });
    d.groups.forEach(function (g) {
      if (expanded[g[0]]) return;
      R.push({ updateDimensionGroup: { dimensionGroup: { range: { sheetId: sid, dimension: 'ROWS', startIndex: g[1], endIndex: g[2] }, depth: 1, collapsed: true }, fields: 'collapsed' } });
    });
    if (R.length) await CT_.gapi(tok, 'POST', CT_.EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: R } });
    CT_.S.meta.grpLayout = newLayout;
    CT_.S.meta.ovHash = ovHash;
    CT_.S.meta.ovPending = false;
    // Оформлення — один раз для кожної таблиці (не ламає збереження, якщо не вдалося)
    if (CT_.S.meta.fmt !== fmtKey) {
      try {
        // попереднє оформлення (старої версії) прибираємо, щоб правила й захист не дублювалися
        var old = await CT_.gapi(tok, 'GET', CT_.EP.sheets + '/spreadsheets/' + ss, { query: { fields: 'sheets(properties(sheetId),conditionalFormats,protectedRanges(protectedRangeId,description),basicFilter)' } });
        var clean = [];
        (old.sheets || []).forEach(function (sh) {
          var id = sh.properties.sheetId;
          if (id !== sid && id !== sidDx && id !== sidGm && id !== sidPc && id !== sidLn) return;
          for (var k = (sh.conditionalFormats || []).length - 1; k >= 0; k--) clean.push({ deleteConditionalFormatRule: { sheetId: id, index: k } });
          (sh.protectedRanges || []).forEach(function (pr) { if (/Журнал(у)? КТ/.test(pr.description || '')) clean.push({ deleteProtectedRange: { protectedRangeId: pr.protectedRangeId } }); });
          if (sh.basicFilter) clean.push({ clearBasicFilter: { sheetId: id } });
        });
        await CT_.gapi(tok, 'POST', CT_.EP.sheets + '/spreadsheets/' + ss + ':batchUpdate', { json: { requests: clean.concat(formatRequests(sid, sidDx, sidGm, sidPc, sidLn)) } });
        CT_.S.meta.fmt = fmtKey;
      } catch (e) { console.warn('Оформлення таблиці не застосовано:', e); }
    }
    CT_.saveState();
  }

  async function run(tok, save) {
    await CT_.ensureWorkspace(tok);
    var rep = { pulled: await CT_.pull(tok), pushed: 0, files: 0 };
    CT_.S.meta.lastPull = new Date().toISOString();
    if (save) {
      rep.files = await CT_.syncFiles(tok);
      rep.pushed = await CT_.push(tok);
      for (var k = 0; k < 3; k++) {
        var got = await CT_.pull(tok);
        rep.pulled += got;
        if (!got) break;
      }
      CT_.S.meta.lastSync = CT_.S.meta.lastPull = new Date().toISOString();
      CT_.S.meta.ovPending = true;   // аркуші огляду оновляться у фоні — збереження їх не чекає
    }
    try {
      await CT_.gmFlush(tok);
      if (await CT_.gmPull(tok) >= 0) CT_.S.meta.gmReadAt = new Date().toISOString();
      await CT_.pcFlush(tok);
      await CT_.pcPull(tok);
      await CT_.lnFlush(tok);
      await CT_.lnPull(tok);
      await CT_.ptFlush(tok);
      await CT_.ptPull(tok);
      if (window.updateGeminiBtn) window.updateGeminiBtn();
    } catch (e) { console.warn('Лічильник Gemini не синхронізовано:', e); }
    try { if (CT_.settingsSync) await CT_.settingsSync(tok); }
    catch (e) { console.warn('Налаштування не синхронізовано:', e); }
    try { if (CT_.dictSync) await CT_.dictSync(tok); }
    catch (e) { console.warn('Довідники не синхронізовано:', e); }
    try { if (CT_.schedSync) { await CT_.schedSync(tok); if (window.schedRender) window.schedRender(); } }
    catch (e) { console.warn('Закріплені лікарі графіка не синхронізовано:', e); }
    CT_.saveState();
    CT_.persistPage();
    if (CT_.S.meta.ovPending) CT_.scheduleOverview();
    return rep;
  }

  // спільне для інших частин синхронізації
  CT_.run = run;
  CT_.writeOverview = writeOverview;
})();
