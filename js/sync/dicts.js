/* 📚 Довідники (ділянки тіла й діагнози) — спільні для всіх комп'ютерів через аркуш «Довідники» Google Таблиці.
   Рядок = одне рішення лікаря: Тип | Назва | Стан | Була назва | Змінено.
     Стан: «додана» (свій варіант), «прибрана» (✕), «активна» (повернута), «перейменовано» (Була назва → Назва), «скасовано».
   Синхронізація — під час «Зберегти»: свої зміни з часу останньої синхронізації пишуться в таблицю, чужі — беруться
   з таблиці. Якщо одне й те саме змінили на двох комп'ютерах — перемагає пізніша зміна (колонка «Змінено»).
   Аркуш можна правити й вручну в Google Таблиці. */
(function () {
  if (window.CT_BACKEND === 'server') return;   // з власного сервера — Google-синхронізація не працює (js/server/client.js)
  'use strict';
  var CT_ = window.__ctSync || (window.__ctSync = {});
  var TAB = 'Довідники', HEADERS = ['Тип', 'Назва', 'Стан', 'Була назва', 'Змінено'];
  var KINDS = { bodyPart: 'Ділянка тіла', diagnosis: 'Діагноз' };
  var KIND_BY_LABEL = { 'ділянка тіла': 'bodyPart', 'ділянка': 'bodyPart', 'діагноз': 'diagnosis' };
  var ST = { add: 'додана', hide: 'прибрана', none: 'активна', ren: 'перейменовано', unren: 'скасовано' };
  var SNAP_KEY = window.CT_KEYS.dictSync, DICTS_KEY = window.CT_KEYS.dicts;
  var tabReady = '';

  function custom() { try { return JSON.parse(localStorage.getItem(DICTS_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function low(s) { return String(s || '').trim().toLowerCase(); }
  function snap() { try { var s = JSON.parse(localStorage.getItem(SNAP_KEY) || '{}'); return s && s.e ? s : { e: {} }; } catch (e) { return { e: {} }; } }
  function setSnap(s) { try { localStorage.setItem(SNAP_KEY, JSON.stringify(s)); } catch (e) {} }

  /* Поточний стан довідників цього браузера → { ключ: {kind, name, old, v} } */
  function localEntries() {
    var c = custom(), out = {};
    Object.keys(KINDS).forEach(function (kind) {
      (c[kind] || []).forEach(function (n) { if (n) out['n|' + kind + '|' + low(n)] = { kind: kind, name: n, v: 'add' }; });
      (c[kind + 'Hidden'] || []).forEach(function (n) { if (n) out['n|' + kind + '|' + low(n)] = { kind: kind, name: n, v: 'hide' }; });
      var r = c[kind + 'Rename'] || {};
      Object.keys(r).forEach(function (o) { if (o && r[o] && r[o] !== o) out['r|' + kind + '|' + low(o)] = { kind: kind, old: o, name: r[o], v: 'ren' }; });
    });
    return out;
  }
  function sig(e) { return !e ? 'none' : e.v === 'ren' ? 'ren:' + e.name : e.v; }

  /* Застосувати об'єднаний стан до довідників браузера (без «touch», щоб не зациклитись). */
  function apply(merged) {
    var c = custom(), before = JSON.stringify(c);
    Object.keys(KINDS).forEach(function (kind) {
      var list = [], hid = [], ren = {};
      Object.keys(merged).forEach(function (k) {
        var e = merged[k]; if (e.kind !== kind) return;
        if (k.charAt(0) === 'n') { if (e.v === 'add') list.push(e.name); else if (e.v === 'hide') hid.push(e.name); }
        else if (e.v === 'ren' && e.name) ren[e.old] = e.name;
      });
      c[kind] = list; c[kind + 'Hidden'] = hid; c[kind + 'Rename'] = ren;
    });
    var after = JSON.stringify(c);
    if (after === before) return false;
    try { localStorage.setItem(DICTS_KEY, after); } catch (e) {}
    return true;
  }

  async function ensureTab(tok, ss) {
    if (tabReady === ss) return;
    var added = await CT_.G.ensureTabs(tok, ss, [[TAB, false]]);
    if (added.length) await CT_.G.write(tok, ss, "'" + TAB + "'!A1:E1", [HEADERS]);
    tabReady = ss;
  }
  async function readRemote(tok, ss) {
    var rows = await CT_.G.rows(tok, ss, TAB, 2, 5000, 'E'), out = {};
    rows.forEach(function (r) {
      var kind = KIND_BY_LABEL[low(r[0])], name = String(r[1] || '').trim(), st = low(r[2]), old = String(r[3] || '').trim(), at = String(r[4] || '');
      if (!kind) return;
      var key, e;
      if (st === ST.ren || st === ST.unren) {
        if (!old) return;
        key = 'r|' + kind + '|' + low(old);
        e = { kind: kind, old: old, name: st === ST.ren ? name : '', v: st === ST.ren && name ? 'ren' : 'none' };
      } else {
        if (!name) return;
        key = 'n|' + kind + '|' + low(name);
        e = { kind: kind, name: name, v: st === ST.hide ? 'hide' : st === ST.add ? 'add' : 'none' };
      }
      if (!at) at = '1970-01-01T00:00:00.000Z';   // рядок, доданий вручну без дати — найстаріший
      e.at = at;
      if (!out[key] || out[key].at <= at) out[key] = e;
    });
    return out;
  }
  function row(k, e) {
    var isRen = k.charAt(0) === 'r';
    var st = isRen ? (e.v === 'ren' ? ST.ren : ST.unren) : ST[e.v] || ST.none;
    return [KINDS[e.kind], isRen ? (e.name || '') : e.name, st, isRen ? e.old : '', e.at || ''];
  }

  /* Об'єднати свої зміни з таблицею. Повертає true, якщо довідники цього браузера змінились. */
  async function sync(tok) {
    var ss = CT_.S.meta && CT_.S.meta.ss;
    if (!ss) return false;
    await ensureTab(tok, ss);
    var s = snap(), loc = localEntries(), remote = await readRemote(tok, ss), now = new Date().toISOString();
    var keys = {}, merged = {}, mine = 0;
    [loc, s.e, remote].forEach(function (m) { Object.keys(m).forEach(function (k) { keys[k] = 1; }); });
    Object.keys(keys).forEach(function (k) {
      var l = loc[k], last = s.e[k], r = remote[k];
      var lastSig = last ? last.sig : 'none';
      if (sig(l) !== lastSig) {            // змінено тут з часу останньої синхронізації
        var base = l || last || r;
        merged[k] = l ? Object.assign({}, l, { at: now }) : { kind: base.kind, name: k.charAt(0) === 'r' ? '' : base.name, old: base.old, v: 'none', at: now };
        if (r && r.at > now) merged[k] = r;  // (годинники різних ПК) — пізніша зміна перемагає
        mine++;
      } else if (r) {
        merged[k] = r;
      } else if (l) {
        merged[k] = Object.assign({}, l, { at: last && last.at || now });
      } else if (last) {
        merged[k] = { kind: last.kind, name: last.name, old: last.old, v: 'none', at: last.at };
      }
    });
    // таблиця: повний перелік, якщо в ній чогось бракує або щось змінилось тут
    var need = mine > 0 || Object.keys(merged).some(function (k) { return !remote[k] || remote[k].at !== merged[k].at || sig(remote[k]) !== sig(merged[k]); });
    if (need) {
      var ks = Object.keys(merged).sort(function (a, b) {
        var ea = merged[a], eb = merged[b];
        return (ea.kind + a.charAt(0) + low(ea.name || ea.old)).localeCompare(eb.kind + b.charAt(0) + low(eb.name || eb.old), 'uk');
      });
      var rows = ks.map(function (k) { return row(k, merged[k]); });
      var old = await CT_.G.rows(tok, ss, TAB, 2, 5000, 'E');
      while (rows.length < old.length) rows.push(['', '', '', '', '']);
      if (rows.length) await CT_.G.write(tok, ss, "'" + TAB + "'!A2:E" + (rows.length + 1), rows);
    }
    var changed = apply(merged);
    var ns = { e: {}, at: now };
    Object.keys(merged).forEach(function (k) { var e = merged[k]; ns.e[k] = { kind: e.kind, name: e.name, old: e.old, sig: sig(e.v === 'none' ? null : e), at: e.at }; });
    setSnap(ns);
    return changed;
  }
  CT_.dictSync = function (tok) {
    return sync(tok).then(function (changed) {
      if (changed) {
        if (typeof window.dataChanged === 'function') window.dataChanged(); else if (window.ctDataChanged) window.ctDataChanged();
        ['refreshBodyPartFilter', 'renderStudiesTable', 'renderStats'].forEach(function (f) { if (typeof window[f] === 'function') try { window[f](); } catch (e) {} });
      }
      return changed;
    });
  };
  CT_.TAB_DICTS = TAB;
  window.CTDicts = {
    touch: function () { var s = snap(); s.dirty = true; setSnap(s); },
    entries: localEntries
  };
  CTServices.provide('google', { dicts: { changed: window.CTDicts.touch } });
})();
