/* 🧩 Шар model/ — правила журналу без сторінки й сховища (фільтри, пошук, сортування, пацієнти, ID, статистика).
   Усе лежить у одному об'єкті CTModel (замість десятків глобальних імен) і працює і в браузері, і в Node (tests/unit_*.js).
   CTModel.env — залежності від решти сайту (довідники, реєстр типів, формат дат). Тут — прості значення за замовчуванням
   для Node; у браузері core.js підставляє справжні. */
(function (root) {
  'use strict';
  var M = root.CTModel || (root.CTModel = {});
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  M.env = M.env || {
    canonBodyPart: function (b) { return b; },                 // актуальна назва ділянки з довідника
    canonDx: function (d) { return d; },                       // актуальна назва діагнозу
    modalityOf: function (s) { return (s && s.modality) || 'ct'; },
    modalityDef: function (x) { var k = typeof x === 'string' ? x : (x && x.modality) || 'ct'; return { key: k, contrast: k === 'ct', title: k }; },
    modalityKeys: function () { return ['ct', 'xray', 'dysplasia']; },
    idLabel: function (s) { return String((s && s.id) || ''); },
    typeSearch: function () { return ''; },
    localDay: function (d) { d = d || new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); },
    uaDate: function (v) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? m[3] + '.' + m[2] + '.' + m[1] : String(v || ''); }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = M;
})(typeof globalThis !== 'undefined' ? globalThis : this);
