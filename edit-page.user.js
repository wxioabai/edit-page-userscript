// ==UserScript==
// @name         网页文字直接编辑 · Edit Page 复刻
// @namespace    workbuddy.editpage
// @version      1.6.0
// @description  点击网页文字原位编辑、点图片可替换、点选移除干扰元素，改动可保存成快照、下次打开页面一键导入；支持视窗/整页截图、撤销重做、选区格式。Alt+Shift+E 开关。
// @author       WorkBuddy
// @match        *://*/*
// @run-at       document-end
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  if (window.__epUserScriptLoaded) return;
  window.__epUserScriptLoaded = true;

  var POS_KEY = 'pos';
  var HIDE_LAUNCHER_KEY = 'hide-launcher';
  var AUTO_HIDE_KEY = 'auto-hide-seconds';
  var AUTO_HIDE_DEFAULT = 5;
  var SNAP_PREFIX = 'snap:';
  var SNAP_INDEX_KEY = 'snap-index';
  var SNAP_AUTO_KEY = 'snap-auto';
  var SNAP_IGNORE_KEY = 'snap-ignore';
  var SNAP_MAX_CHARS = 3000000;
  // 快照匹配时默认忽略的 URL 参数（缓存击穿 / 埋点类，每次刷新都会变）
  var NOISE_PARAMS = {
    trnd: 1, rnd: 1, rand: 1, random: 1, nonce: 1, nocache: 1, cachebust: 1, cachebuster: 1,
    ts: 1, timestamp: 1, time: 1, _t: 1, _dc: 1, _ts: 1, refresh: 1,
    gclid: 1, fbclid: 1, msclkid: 1, yclid: 1, dclid: 1, igshid: 1, twclid: 1, spm: 1
  };
  // 名字太通用，只有值是纯数字时才当作时间戳忽略
  var NUMERIC_NOISE = { t: 1, cb: 1, callback: 1, _: 1, r: 1 };
  var INLINE = {
    SPAN: 1, A: 1, B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1, STRIKE: 1,
    SMALL: 1, CODE: 1, BR: 1, SUB: 1, SUP: 1, MARK: 1, Q: 1, TIME: 1,
    ABBR: 1, CITE: 1, KBD: 1, VAR: 1, WBR: 1, FONT: 1, IMG: 1, SVG: 1
  };
  var SKIP = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1,
    SVG: 1, CANVAS: 1, IFRAME: 1, VIDEO: 1, AUDIO: 1, OBJECT: 1, EMBED: 1
  };

  var S = {
    built: false, active: false, seq: 0,
    original: {}, seen: {},
    imgSeq: 0, imgOriginal: {}, imgTarget: null,
    removing: false, removeBase: null, removeEl: null, removeLevel: 0,
    removals: [], removeSeq: 0,
    shotBusy: false, shotBlob: null, shotUrl: null, fixedHidden: [],
    history: [{}], hIndex: 0,
    batch: null, batchTimer: null,
    formatCount: 0, suppress: false,
    selEl: null, lastRange: null,
    uiHidden: false, unhideTimer: null, launcherHidden: false,
    autoHideSeconds: AUTO_HIDE_DEFAULT,
    snapAuto: false, snapTip: true, snapIgnore: [],
    handlers: [], observer: null, markTimer: null, drag: null,
    els: {
      launcher: null, hist: null, fmt: null, toast: null, settings: null, image: null,
      removeHint: null, removeBar: null, shotMenu: null, shotLayer: null,
      snap: null, snapPrompt: null
    }
  };

  function store(key, value) {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(key, value);
      else localStorage.setItem('ep-us-' + key, JSON.stringify(value));
    } catch (e) {}
  }
  function load(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        var v = GM_getValue(key, fallback);
        return v === undefined ? fallback : v;
      }
      var raw = localStorage.getItem('ep-us-' + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function unstore(key) {
    try {
      if (typeof GM_deleteValue === 'function') { GM_deleteValue(key); return; }
      localStorage.removeItem('ep-us-' + key);
    } catch (e) {
      try { store(key, ''); } catch (e2) {}
    }
  }
  function on(target, type, fn, capture) {
    target.addEventListener(type, fn, capture);
    S.handlers.push([target, type, fn, capture]);
  }

  var CSS = [
    '#ep-launcher{position:fixed;right:18px;bottom:18px;z-index:2147483000;display:flex;align-items:center;gap:7px;',
    'margin:0;border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:10px 15px;background:#1f2328;color:#fff;',
    'font:600 13px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    'letter-spacing:normal;text-transform:none;cursor:pointer;box-shadow:0 8px 26px rgba(0,0,0,.24);',
    'opacity:.94;user-select:none;-webkit-user-select:none;transition:background-color .15s,opacity .15s,transform .15s}',
    '#ep-launcher:hover{opacity:1;transform:translateY(-1px)}',
    '#ep-launcher.on{background:#c8553d;border-color:rgba(255,255,255,.22)}',
    '#ep-launcher .ep-ico{font-size:14px;line-height:1}',
    '#ep-launcher .ep-txt{white-space:nowrap}',
    '#ep-launcher .ep-shot{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;',
    'margin:0 -4px 0 1px;background:rgba(255,255,255,.14);font-size:13px;line-height:1;cursor:pointer}',
    '#ep-launcher .ep-shot:hover{background:rgba(255,255,255,.3)}',
    '#ep-launcher .ep-shot.busy{opacity:.45}',

    'body.ep-editing [data-ep-id]{cursor:text;transition:outline-color .12s,background-color .12s}',
    'body.ep-editing [data-ep-id]:hover{outline:1px dashed rgba(200,85,61,.65);outline-offset:2px;background-color:rgba(200,85,61,.045);border-radius:3px}',
    'body.ep-editing [data-ep-id]:focus{outline:2px solid rgba(200,85,61,.9);outline-offset:2px;background-color:rgba(200,85,61,.055)}',

    '#ep-history{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483000;display:none;',
    'align-items:center;gap:8px;background:#1f2328;color:#fff;border-radius:14px;padding:9px 12px;',
    'box-shadow:0 12px 36px rgba(0,0,0,.3);font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;',
    'white-space:nowrap;letter-spacing:normal}',
    '#ep-history button{border:0;background:rgba(255,255,255,.1);color:#fff;border-radius:8px;padding:6px 11px;',
    'cursor:pointer;font:inherit;margin:0;line-height:1.4;text-transform:none}',
    '#ep-history button:hover:not(:disabled){background:rgba(255,255,255,.22)}',
    '#ep-history button:disabled{opacity:.35;cursor:default}',
    '#ep-history button.on{background:#e5484d;color:#fff}',
    '#ep-history button.on:hover{background:#cf3b40}',
    '#ep-history .ep-drag{cursor:grab;color:#9ca3af;padding:0 5px;letter-spacing:1px;user-select:none}',
    '#ep-history .ep-sep{width:1px;height:18px;background:rgba(255,255,255,.2)}',
    '#ep-history .ep-count{color:#ffc9b8;font-weight:700}',
    '#ep-history .ep-hint{color:#b6bcc4;font-size:12px}',

    '#ep-format{position:fixed;z-index:2147483001;display:none;align-items:center;gap:4px;background:#fff;color:#20242a;',
    'border:1px solid #e5e7eb;border-radius:12px;padding:6px;box-shadow:0 10px 30px rgba(0,0,0,.18);',
    'font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;white-space:nowrap;letter-spacing:normal}',
    '#ep-format button{min-width:28px;height:28px;border:0;background:transparent;border-radius:7px;cursor:pointer;',
    'color:#20242a;font:inherit;font-weight:600;margin:0;padding:0 4px;line-height:1}',
    '#ep-format button:hover{background:#f3f4f6}',
    '#ep-format .ep-size{min-width:46px;text-align:center;color:#6b7280;font-size:11px}',
    '#ep-format input[type=color]{width:24px;height:24px;padding:0;border:0;background:transparent;cursor:pointer;margin:0}',
    '#ep-format .ep-sep{width:1px;height:18px;background:#e5e7eb;margin:0 2px}',

    '#ep-toast{position:fixed;left:20px;bottom:20px;z-index:2147483002;max-width:min(420px,80vw);',
    'background:rgba(31,35,40,.95);color:#fff;border-radius:10px;padding:9px 14px;',
    'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;',
    'box-shadow:0 10px 30px rgba(0,0,0,.22);opacity:0;transform:translateY(6px);',
    'transition:opacity .2s,transform .2s;pointer-events:none;letter-spacing:normal}',
    '#ep-toast.show{opacity:1;transform:none}',
    'body.ep-editing #ep-toast,body.ep-snap-tip #ep-toast{bottom:78px}',

    '#ep-settings{position:fixed;right:18px;bottom:76px;z-index:2147483001;display:none;width:238px;background:#fff;',
    'color:#20242a;border:1px solid #e5e7eb;border-radius:14px;padding:14px;box-shadow:0 14px 40px rgba(0,0,0,.18);',
    'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:normal}',
    '#ep-settings.show{display:block}',
    '#ep-settings h5{margin:0 0 4px;font-size:13px;font-weight:700;line-height:1.4}',
    '#ep-settings p{margin:0 0 10px;color:#6b7280;font-size:11px;line-height:1.5}',
    '#ep-settings .ep-set-row{display:flex;align-items:center;gap:7px;margin-bottom:10px}',
    '#ep-settings input[type=number]{width:68px;height:30px;border:1px solid #d1d5db;border-radius:8px;padding:0 8px;',
    'font:inherit;color:inherit;background:#fff;margin:0}',
    '#ep-settings .ep-unit{color:#6b7280}',
    '#ep-settings .ep-set-actions{display:flex;gap:6px}',
    '#ep-settings .ep-set-actions button{flex:1;height:30px;border-radius:8px;border:1px solid #d1d5db;background:#fff;',
    'cursor:pointer;font:inherit;font-weight:600;margin:0;color:#20242a}',
    '#ep-settings .ep-set-actions button.primary{background:#1f2328;color:#fff;border-color:#1f2328}',

    '#ep-snap{position:fixed;right:18px;bottom:76px;z-index:2147483001;display:none;width:266px;background:#fff;',
    'color:#20242a;border:1px solid #e5e7eb;border-radius:14px;padding:14px;box-shadow:0 14px 40px rgba(0,0,0,.18);',
    'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:normal}',
    '#ep-snap.show{display:block}',
    '#ep-snap h5{margin:0 0 4px;font-size:13px;font-weight:700;line-height:1.4}',
    '#ep-snap .ep-snp-sub{color:#6b7280;font-size:11px;line-height:1.5;margin:0 0 6px}',
    '#ep-snap .ep-snp-rule{color:#9ca3af;font-size:10px;line-height:1.45;margin:0 0 9px;cursor:pointer;',
    'border-bottom:1px dashed #e5e7eb;padding-bottom:6px}',
    '#ep-snap .ep-snp-rule:hover{color:#6b7280}',
    '#ep-snap .ep-snp-rule b{color:#6b7280;font-weight:600}',
    '#ep-snap .ep-snp-now{margin:0 0 8px;color:#374151}',
    '#ep-snap .ep-snp-now b{color:#111827;font-weight:700}',
    '#ep-snap .ep-snp-actions{display:flex;gap:6px;margin:0 0 4px}',
    '#ep-snap .ep-snp-actions button,#ep-snap .ep-snp-row button{height:30px;border-radius:8px;border:1px solid #d1d5db;',
    'background:#fff;cursor:pointer;font:inherit;font-weight:600;margin:0;color:#20242a}',
    '#ep-snap .ep-snp-actions button{flex:1}',
    '#ep-snap button.primary{background:#1f2328;color:#fff;border-color:#1f2328}',
    '#ep-snap button:disabled{opacity:.4;cursor:default}',
    '#ep-snap .ep-snp-saved{border-top:1px solid #f0f1f3;margin:10px 0 0;padding-top:9px}',
    '#ep-snap .ep-snp-meta{color:#6b7280;font-size:11px;line-height:1.5;margin:0 0 8px}',
    '#ep-snap .ep-snp-row{display:flex;gap:6px}',
    '#ep-snap .ep-snp-row button{flex:1;height:28px;font-size:11px;padding:0 6px}',
    '#ep-snap .ep-snp-auto{display:flex;align-items:center;gap:6px;margin:10px 0 0;color:#374151;font-size:11px;cursor:pointer}',
    '#ep-snap .ep-snp-auto input{margin:0;flex:0 0 auto}',
    '#ep-snap .ep-snp-foot{margin:8px 0 0;color:#9ca3af;font-size:10px;line-height:1.5}',
    '#ep-snap .ep-snp-foot button{border:0;background:transparent;color:#b91c1c;cursor:pointer;font:inherit;padding:0;',
    'text-decoration:underline}',

    '#ep-snap-prompt{position:fixed;left:18px;bottom:18px;z-index:2147483000;display:none;align-items:center;gap:8px;',
    'max-width:340px;padding:9px 10px 9px 13px;border-radius:12px;background:#1f2328;color:#fff;',
    'border:1px solid rgba(255,255,255,.14);box-shadow:0 12px 30px rgba(0,0,0,.22);',
    'font:500 12px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:normal}',
    '#ep-snap-prompt.show{display:flex}',
    '#ep-snap-prompt .ep-snp-txt{flex:1;min-width:0}',
    '#ep-snap-prompt .ep-snp-txt b{font-weight:700}',
    '#ep-snap-prompt .ep-snp-time{color:#9ca3af;font-weight:400}',
    '#ep-snap-prompt button{border:0;border-radius:8px;padding:5px 11px;cursor:pointer;font:600 11px/1.3 inherit;margin:0}',
    '#ep-snap-prompt button[data-snp="import"]{background:#fff;color:#1f2328}',
    '#ep-snap-prompt button[data-snp="later"]{background:rgba(255,255,255,.16);color:#fff;padding:5px 9px}',

    'body.ep-editing [data-ep-img]{cursor:pointer}',
    'body.ep-editing [data-ep-img]:hover{outline:2px dashed rgba(200,85,61,.75);outline-offset:2px}',

    '#ep-image{position:fixed;z-index:2147483001;display:none;width:252px;background:#fff;color:#20242a;border:1px solid #e5e7eb;',
    'border-radius:14px;padding:12px;box-shadow:0 14px 40px rgba(0,0,0,.2);',
    'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:normal}',
    '#ep-image.show{display:block}',
    '#ep-image .ep-img-head{font-weight:700;font-size:13px;margin:0 0 9px;line-height:1.4}',
    '#ep-image .ep-img-top{display:flex;gap:10px;align-items:center;margin-bottom:9px}',
    '#ep-image .ep-img-preview{width:62px;height:62px;object-fit:cover;border-radius:8px;border:1px solid #e5e7eb;background:#f3f4f6;flex:0 0 auto;margin:0}',
    '#ep-image .ep-img-tip{color:#6b7280;font-size:11px;line-height:1.5;margin:0}',
    '#ep-image button{border:1px solid #d1d5db;background:#fff;color:#20242a;border-radius:8px;height:30px;padding:0 10px;',
    'cursor:pointer;font:inherit;font-weight:600;margin:0;line-height:1}',
    '#ep-image button:hover{background:#f9fafb}',
    '#ep-image button.primary{background:#1f2328;border-color:#1f2328;color:#fff}',
    '#ep-image button.primary:hover{background:#11151a}',
    '#ep-image button:disabled{opacity:.4;cursor:default}',
    '#ep-image .ep-img-upload{width:100%;margin-bottom:8px}',
    '#ep-image .ep-img-url-row{display:flex;gap:6px;margin-bottom:8px}',
    '#ep-image .ep-img-url{flex:1;min-width:0;height:30px;border:1px solid #d1d5db;border-radius:8px;padding:0 8px;',
    'font:inherit;color:inherit;background:#fff;margin:0}',
    '#ep-image .ep-img-foot{display:flex;gap:6px}',
    '#ep-image .ep-img-foot button{flex:1}',
    '#ep-image .ep-img-file{display:none}',
    '#ep-image .ep-img-hint{color:#9ca3af;font-size:10px;line-height:1.5;margin:8px 0 0}',

    'body.ep-removing{cursor:crosshair}',
    'body.ep-removing *{cursor:crosshair !important}',
    'body.ep-removing #ep-history button,body.ep-removing #ep-remove-bar button{cursor:pointer !important}',
    'body.ep-removing [data-ep-id]{cursor:crosshair}',
    'body.ep-removing [data-ep-id]:hover,body.ep-removing [data-ep-id]:focus{outline:none !important;background-color:transparent !important}',
    'body.ep-removing [data-ep-img]{cursor:crosshair}',
    'body.ep-removing [data-ep-img]:hover{outline:none !important}',

    '#ep-remove-hint{position:fixed;z-index:2147483001;display:none;pointer-events:none;box-sizing:border-box;',
    'border:2px dashed #e5484d;border-radius:4px;background:rgba(229,72,77,.12)}',
    '#ep-remove-hint.show{display:block}',
    '#ep-remove-hint .ep-rm-label{position:absolute;left:-2px;top:-23px;max-width:min(460px,64vw);overflow:hidden;',
    'text-overflow:ellipsis;white-space:nowrap;background:#e5484d;color:#fff;border-radius:5px;padding:2px 7px;',
    'font:600 11px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;letter-spacing:normal}',
    '#ep-remove-hint .ep-rm-label.below{top:auto;bottom:-23px}',

    '#ep-remove-bar{position:fixed;left:50%;bottom:78px;transform:translateX(-50%);z-index:2147483001;display:none;',
    'align-items:center;gap:10px;background:#e5484d;color:#fff;border-radius:12px;padding:8px 12px;',
    'box-shadow:0 10px 28px rgba(0,0,0,.26);font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;',
    'white-space:nowrap;letter-spacing:normal}',
    '#ep-remove-bar.show{display:flex}',
    '#ep-remove-bar .ep-rm-title{font-weight:700}',
    '#ep-remove-bar .ep-rm-tip{color:#ffe0e1;font-size:11px}',
    '#ep-remove-bar button{border:0;background:rgba(255,255,255,.2);color:#fff;border-radius:8px;padding:5px 10px;',
    'cursor:pointer;font:inherit;font-weight:600;margin:0;line-height:1.4}',
    '#ep-remove-bar button:hover:not(:disabled){background:rgba(255,255,255,.34)}',
    '#ep-remove-bar button:disabled{opacity:.45;cursor:default}',

    '#ep-shot-menu{position:fixed;z-index:2147483001;display:none;width:214px;background:#fff;color:#20242a;',
    'border:1px solid #e5e7eb;border-radius:12px;padding:6px;box-shadow:0 14px 40px rgba(0,0,0,.18);',
    'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;letter-spacing:normal}',
    '#ep-shot-menu.show{display:block}',
    '#ep-shot-menu button{display:block;width:100%;text-align:left;border:0;background:transparent;border-radius:8px;',
    'padding:8px 10px;cursor:pointer;font:inherit;color:inherit;margin:0;line-height:1.45}',
    '#ep-shot-menu button:hover{background:#f3f4f6}',
    '#ep-shot-menu .ep-shot-tip{color:#9ca3af;font-size:10px;line-height:1.5;margin:4px 8px 2px}',

    '#ep-shot-layer{position:fixed;inset:0;z-index:2147483003;display:none;align-items:center;justify-content:center;',
    'padding:4vh 4vw;background:rgba(15,17,21,.58)}',
    '#ep-shot-layer.show{display:flex}',
    '#ep-shot-preview{display:flex;flex-direction:column;width:min(880px,90vw);max-height:88vh;background:#0f1115;',
    'border-radius:14px;padding:12px;box-shadow:0 26px 70px rgba(0,0,0,.5);',
    'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;letter-spacing:normal}',
    '#ep-shot-preview .ep-shot-head{display:flex;align-items:baseline;gap:10px;color:#e5e7eb;margin-bottom:10px}',
    '#ep-shot-preview .ep-shot-title{font-weight:700;font-size:13px}',
    '#ep-shot-preview .ep-shot-meta{color:#9aa3ad;font-size:11px}',
    '#ep-shot-preview img{display:block;width:auto;max-width:100%;height:auto;max-height:66vh;object-fit:contain;',
    'border-radius:8px;background:#20242a;margin:0 auto;cursor:zoom-in}',
    '#ep-shot-preview .ep-shot-foot{display:flex;align-items:center;gap:8px;margin-top:12px}',
    '#ep-shot-preview .ep-shot-grow{flex:1}',
    '#ep-shot-preview button{height:32px;padding:0 14px;border-radius:8px;border:1px solid rgba(255,255,255,.22);',
    'background:rgba(255,255,255,.1);color:#fff;cursor:pointer;font:inherit;font-weight:600;margin:0;line-height:1}',
    '#ep-shot-preview button:hover{background:rgba(255,255,255,.2)}',
    '#ep-shot-preview button.primary{background:#fff;color:#101319;border-color:#fff}',
    '#ep-shot-preview button.primary:hover{background:#e8eaed}',

    'body.ep-ui-hidden #ep-launcher,body.ep-ui-hidden #ep-history,body.ep-ui-hidden #ep-format,body.ep-ui-hidden #ep-toast,body.ep-ui-hidden #ep-settings,body.ep-ui-hidden #ep-image,body.ep-ui-hidden #ep-remove-hint,body.ep-ui-hidden #ep-remove-bar,body.ep-ui-hidden #ep-shot-menu,body.ep-ui-hidden #ep-snap,body.ep-ui-hidden #ep-snap-prompt{display:none !important}',
    '#ep-launcher.ep-pref-hidden{display:none !important}',
    'body.ep-ui-hidden [data-ep-id]:hover,body.ep-ui-hidden [data-ep-id]:focus{outline:none !important;background-color:transparent !important;box-shadow:none !important}',
    'body.ep-ui-hidden [data-ep-img]:hover{outline:none !important}',
    'body.ep-ui-hidden [data-ep-id]{cursor:auto}'
  ].join('');

  function injectStyles() {
    if (document.getElementById('ep-us-style')) return;
    var el;
    if (typeof GM_addStyle === 'function') {
      el = GM_addStyle(CSS);
      if (el && el.id !== 'ep-us-style') { try { el.id = 'ep-us-style'; } catch (e) {} }
    }
    if (!el) {
      el = document.createElement('style');
      el.id = 'ep-us-style';
      el.textContent = CSS;
      (document.head || document.documentElement).appendChild(el);
    }
  }

  function toast(msg) {
    var t = S.els.toast;
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t.__epTimer);
    t.__epTimer = setTimeout(function () { t.classList.remove('show'); }, 2200);
  }

  function applyLauncherPref() {
    S.launcherHidden = !!load(HIDE_LAUNCHER_KEY, false);
    if (S.els.launcher) S.els.launcher.classList.toggle('ep-pref-hidden', S.launcherHidden);
  }

  function setLauncherHidden(hidden) {
    store(HIDE_LAUNCHER_KEY, !!hidden);
    S.launcherHidden = !!hidden;
    if (S.els.launcher) S.els.launcher.classList.toggle('ep-pref-hidden', S.launcherHidden);
    if (hidden) toast('右下角按钮已隐藏：Alt+Shift+E 开启编辑，Alt+Shift+H 截图时隐藏界面');
    else toast('右下角按钮已显示');
  }

  function setUiHidden(hidden, restoreAfterMs, quiet) {
    clearTimeout(S.unhideTimer);
    S.uiHidden = !!hidden;
    document.body.classList.toggle('ep-ui-hidden', S.uiHidden);
    if (S.uiHidden) {
      if (S.batch) commitBatch();
      hideFmt();
      closeImagePicker();
      closeSettings();
      closeShotMenu();
      hideRemoveHint();
      S.selEl = null;
      try {
        var ae = document.activeElement;
        if (ae && ae.blur && ae.closest && ae.closest('[data-ep-id]')) ae.blur();
      } catch (e) {}
      try {
        var sel = window.getSelection();
        if (sel) sel.removeAllRanges();
      } catch (e) {}
      if (restoreAfterMs > 0) {
        S.unhideTimer = setTimeout(function () {
          setUiHidden(false, 0, quiet);
          if (!quiet) toast('界面已恢复');
        }, restoreAfterMs);
      }
    } else if (!quiet) {
      toast('界面已恢复');
    }
  }

  function buildLauncher() {
    injectStyles();
    var btn = document.createElement('button');
    btn.id = 'ep-launcher';
    btn.type = 'button';
    btn.setAttribute('data-ep-ui', '');
    btn.title = '编辑网页文字（Alt+Shift+E）';
    btn.innerHTML =
      '<span class="ep-ico">✎</span><span class="ep-txt">编辑文字</span>' +
      '<span class="ep-shot" role="button" title="截图：当前视窗 / 整张网页">⛶</span>';
    document.body.appendChild(btn);
    S.els.launcher = btn;

    var pos = load(POS_KEY, null);
    if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
      btn.style.left = Math.min(Math.max(4, pos.left), Math.max(4, window.innerWidth - 140)) + 'px';
      btn.style.top = Math.min(Math.max(4, pos.top), Math.max(4, window.innerHeight - 52)) + 'px';
      btn.style.right = 'auto';
      btn.style.bottom = 'auto';
    }

    var sx = 0, sy = 0, startLeft = 0, startTop = 0, moved = false, dragging = false, onShot = false;
    btn.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      onShot = !!(e.target && e.target.closest && e.target.closest('.ep-shot'));
      var r = btn.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY;
      startLeft = r.left; startTop = r.top;
      moved = false; dragging = true;
      e.preventDefault();
    });
    document.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 4) {
        moved = true;
        btn.style.left = startLeft + 'px';
        btn.style.top = startTop + 'px';
        btn.style.right = 'auto';
        btn.style.bottom = 'auto';
      }
      if (!moved) return;
      var left = Math.min(Math.max(4, startLeft + dx), Math.max(4, window.innerWidth - btn.offsetWidth - 4));
      var top = Math.min(Math.max(4, startTop + dy), Math.max(4, window.innerHeight - btn.offsetHeight - 4));
      btn.style.left = left + 'px';
      btn.style.top = top + 'px';
    });
    document.addEventListener('mouseup', function () {
      if (!dragging) return;
      dragging = false;
      if (moved) {
        store(POS_KEY, { left: parseFloat(btn.style.left) || 0, top: parseFloat(btn.style.top) || 0 });
      } else if (onShot) {
        openShotMenu();
      } else {
        toggle();
      }
    });
    btn.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      openSettings();
    });
  }

  function buildSettings() {
    if (S.els.settings) return;
    var panel = document.createElement('div');
    panel.id = 'ep-settings';
    panel.setAttribute('data-ep-ui', '');
    panel.innerHTML =
      '<h5>完成编辑后自动隐藏</h5>' +
      '<p>给截图留出干净画面；0 表示不隐藏。</p>' +
      '<div class="ep-set-row"><input id="ep-set-seconds" type="number" min="0" max="300" step="1" value="' + S.autoHideSeconds + '"><span class="ep-unit">秒</span></div>' +
      '<div class="ep-set-actions"><button type="button" data-set="cancel">取消</button><button type="button" class="primary" data-set="save">保存</button></div>';
    document.body.appendChild(panel);
    S.els.settings = panel;

    panel.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-set]') : null;
      if (!b) return;
      if (b.getAttribute('data-set') === 'save') saveAutoHide();
      else closeSettings();
    });
    panel.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveAutoHide(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeSettings(); }
    });
  }

  function openSettings() {
    if (!S.els.settings) buildSettings();
    closeSnapPanel();
    var panel = S.els.settings;
    var input = document.getElementById('ep-set-seconds');
    if (input) input.value = S.autoHideSeconds;
    panel.classList.add('show');
    var btn = S.els.launcher;
    if (btn && getComputedStyle(btn).display !== 'none') {
      var r = btn.getBoundingClientRect();
      var left = Math.min(Math.max(8, r.right - panel.offsetWidth), Math.max(8, window.innerWidth - panel.offsetWidth - 8));
      var top = r.top - panel.offsetHeight - 10;
      if (top < 8) top = Math.min(r.bottom + 10, window.innerHeight - panel.offsetHeight - 8);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    }
    if (input) { input.focus(); input.select(); }
  }

  function closeSettings() {
    if (S.els.settings) S.els.settings.classList.remove('show');
  }

  function saveAutoHide() {
    var input = document.getElementById('ep-set-seconds');
    var v = parseInt(input && input.value, 10);
    if (isNaN(v)) v = AUTO_HIDE_DEFAULT;
    v = Math.max(0, Math.min(300, v));
    S.autoHideSeconds = v;
    store(AUTO_HIDE_KEY, v);
    closeSettings();
    toast(v > 0 ? '已设置：完成编辑后自动隐藏 ' + v + ' 秒' : '已关闭「完成后自动隐藏」');
  }

  function buildImagePicker() {
    if (S.els.image) return;
    var panel = document.createElement('div');
    panel.id = 'ep-image';
    panel.setAttribute('data-ep-ui', '');
    panel.innerHTML =
      '<div class="ep-img-head">更改图片</div>' +
      '<div class="ep-img-top"><img class="ep-img-preview" alt=""><p class="ep-img-tip">上传本地图片，或粘贴图片地址（http / https）。</p></div>' +
      '<button type="button" class="ep-img-upload" data-img="upload">上传本地图片</button>' +
      '<input type="file" class="ep-img-file" accept="image/*">' +
      '<div class="ep-img-url-row"><input type="url" class="ep-img-url" placeholder="粘贴图片 URL"><button type="button" class="primary" data-img="apply">应用</button></div>' +
      '<div class="ep-img-foot"><button type="button" data-img="restore">恢复原图</button><button type="button" data-img="close">关闭</button></div>' +
      '<p class="ep-img-hint">也支持把图片直接粘贴或拖入此面板。</p>';
    document.body.appendChild(panel);
    S.els.image = panel;

    var fileInput = panel.querySelector('.ep-img-file');
    on(panel.querySelector('[data-img="upload"]'), 'click', function () { fileInput.click(); });
    on(fileInput, 'change', function () {
      if (fileInput.files && fileInput.files[0]) readImageFile(fileInput.files[0]);
      fileInput.value = '';
    });
    on(panel.querySelector('[data-img="apply"]'), 'click', function () {
      applyImageUrl(panel.querySelector('.ep-img-url').value);
    });
    var urlInput = panel.querySelector('.ep-img-url');
    on(urlInput, 'keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); applyImageUrl(urlInput.value); }
    });
    on(urlInput, 'paste', function (e) {
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          var f = items[i].getAsFile();
          if (f) { e.preventDefault(); readImageFile(f); return; }
        }
      }
    });
    on(panel.querySelector('[data-img="restore"]'), 'click', restoreImage);
    on(panel.querySelector('[data-img="close"]'), 'click', closeImagePicker);
    on(panel, 'dragover', function (e) { e.preventDefault(); });
    on(panel, 'drop', function (e) {
      e.preventDefault();
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) readImageFile(files[0]);
    });
  }

  function currentImageInfo() {
    var el = S.imgTarget;
    if (!el || !document.body.contains(el)) return null;
    var img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (!img) return null;
    return { el: el, img: img, id: el.getAttribute('data-ep-img') };
  }

  function refreshImagePanel() {
    var info = currentImageInfo();
    if (!info || !S.els.image) return;
    var preview = S.els.image.querySelector('.ep-img-preview');
    preview.src = info.img.getAttribute('src') || info.img.currentSrc || '';
    var restoreBtn = S.els.image.querySelector('[data-img="restore"]');
    var changed = snapshotImage(info.el) !== S.imgOriginal[info.id];
    restoreBtn.disabled = !changed;
  }

  function openImagePicker(target) {
    if (!S.els.image) buildImagePicker();
    S.imgTarget = target;
    var info = currentImageInfo();
    if (!info) return;
    var panel = S.els.image;
    panel.querySelector('.ep-img-url').value = '';
    refreshImagePanel();
    panel.classList.add('show');
    var r = target.getBoundingClientRect();
    var w = panel.offsetWidth, h = panel.offsetHeight;
    var left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), Math.max(8, window.innerWidth - w - 8));
    var top = r.bottom + 10;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 10);
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    try { panel.querySelector('.ep-img-url').focus({ preventScroll: true }); }
    catch (e) { panel.querySelector('.ep-img-url').focus(); }
  }

  function closeImagePicker() {
    if (S.els.image) S.els.image.classList.remove('show');
    S.imgTarget = null;
  }

  function commitImageUrl(url) {
    var info = currentImageInfo();
    if (!info) return;
    if (S.batch) commitBatch();
    var before = snapshotImage(info.el);
    info.img.setAttribute('src', url);
    info.img.removeAttribute('srcset');
    if (info.el.tagName === 'PICTURE') {
      var sources = info.el.querySelectorAll('source');
      for (var i = 0; i < sources.length; i++) sources[i].removeAttribute('srcset');
    }
    var after = snapshotImage(info.el);
    if (after !== before) pushImageHistory(info.id, after);
    closeImagePicker();
    toast('图片已替换：刷新页面可还原');
  }

  function applyImageUrl(raw) {
    var url = (raw || '').trim();
    if (!url) { toast('请输入图片 URL'); return; }
    if (/^data:image\//i.test(url)) { commitImageUrl(url); return; }
    if (!/^https?:\/\//i.test(url)) {
      try {
        var resolved = new URL(url, location.href);
        if (resolved.protocol === 'http:' || resolved.protocol === 'https:') url = resolved.href;
        else { toast('请输入 http/https 图片地址'); return; }
      } catch (e) { toast('图片地址格式不正确'); return; }
    }
    var probe = new Image();
    var settled = false;
    probe.onload = function () { if (settled) return; settled = true; commitImageUrl(url); };
    probe.onerror = function () { if (settled) return; settled = true; toast('图片加载失败，请检查地址'); };
    probe.src = url;
    setTimeout(function () {
      if (settled) return;
      settled = true;
      toast('图片加载超时，请重试或换一个地址');
    }, 10000);
  }

  function readImageFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type || '')) { toast('请选择图片文件'); return; }
    if (file.size > 12 * 1024 * 1024) { toast('图片超过 12MB，请压缩后再试'); return; }
    var reader = new FileReader();
    reader.onload = function () { commitImageUrl(String(reader.result)); };
    reader.onerror = function () { toast('图片读取失败'); };
    reader.readAsDataURL(file);
  }

  function restoreImage() {
    var info = currentImageInfo();
    if (!info) return;
    var original = S.imgOriginal[info.id];
    if (!original) return;
    if (S.batch) commitBatch();
    var before = snapshotImage(info.el);
    applyImageSnapshot(info.el, original);
    var after = snapshotImage(info.el);
    if (after !== before) pushImageHistory(info.id, after);
    closeImagePicker();
    toast('已恢复为原图');
  }

  /* ================= 移除元素 ================= */

  function isOurUI(el) {
    return !!(el && el.closest && el.closest('[data-ep-ui]'));
  }

  function nodePath(el) {
    var parts = [], n = el;
    while (n && n.nodeType === 1 && n !== document.documentElement) {
      var i = 1, s = n.previousElementSibling;
      while (s) { i++; s = s.previousElementSibling; }
      parts.unshift(n.tagName.toLowerCase() + ':nth-child(' + i + ')');
      n = n.parentElement;
    }
    return parts.join('>');
  }

  function climbTarget(base, level) {
    var el = base;
    for (var i = 0; i < level && el; i++) {
      var p = el.parentElement;
      if (!p || p === document.documentElement || p === document.body) break;
      el = p;
    }
    return el;
  }

  function describeEl(el) {
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    var cls = (el.getAttribute('class') || '').replace(/\s+/g, ' ').trim().split(' ');
    if (cls.length && cls[0]) s += '.' + cls.slice(0, 2).join('.');
    var r = el.getBoundingClientRect();
    return s + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
  }

  function buildRemoveUI() {
    if (!S.els.removeHint) {
      var hint = document.createElement('div');
      hint.id = 'ep-remove-hint';
      hint.setAttribute('data-ep-ui', '');
      hint.innerHTML = '<span class="ep-rm-label"></span>';
      document.body.appendChild(hint);
      S.els.removeHint = hint;
    }
    if (!S.els.removeBar) {
      var bar = document.createElement('div');
      bar.id = 'ep-remove-bar';
      bar.setAttribute('data-ep-ui', '');
      bar.innerHTML =
        '<span class="ep-rm-title">移除模式</span>' +
        '<span class="ep-rm-tip">点击移除 · Alt+点击移除父级 · ↑↓ 调层级</span>' +
        '<button type="button" data-rm="restore">恢复全部</button>' +
        '<button type="button" data-rm="exit">退出 (Esc)</button>';
      document.body.appendChild(bar);
      S.els.removeBar = bar;
      on(bar, 'click', function (e) {
        var b = e.target.closest ? e.target.closest('button[data-rm]') : null;
        if (!b) return;
        if (b.getAttribute('data-rm') === 'restore') restoreAllRemovals();
        else setRemoving(false);
      });
    }
  }

  function hideRemoveHint() {
    if (S.els.removeHint) S.els.removeHint.classList.remove('show');
  }

  function showRemoveHint(el) {
    if (!el || !S.els.removeHint) { hideRemoveHint(); return; }
    var r = el.getBoundingClientRect();
    if (!r.width && !r.height) { hideRemoveHint(); return; }
    var hint = S.els.removeHint;
    hint.style.left = r.left + 'px';
    hint.style.top = r.top + 'px';
    hint.style.width = r.width + 'px';
    hint.style.height = r.height + 'px';
    var label = hint.querySelector('.ep-rm-label');
    label.textContent = describeEl(el) + (S.removeLevel > 0 ? ' · 层级 +' + S.removeLevel : '');
    label.classList.toggle('below', r.top < 28);
    hint.classList.add('show');
  }

  function refreshRemoveHint() {
    if (!S.removing || S.uiHidden || !S.removeEl) return;
    if (!document.body.contains(S.removeEl)) { hideRemoveHint(); return; }
    showRemoveHint(S.removeEl);
  }

  function refreshRemoveBar() {
    var bar = S.els.removeBar;
    if (!bar) return;
    var btn = bar.querySelector('[data-rm="restore"]');
    var left = 0;
    for (var i = 0; i < S.removals.length; i++) {
      if (!S.removals[i].node || !S.removals[i].node.isConnected) left++;
    }
    if (btn) btn.disabled = left === 0;
  }

  function setRemoving(on) {
    S.removing = !!on;
    document.body.classList.toggle('ep-removing', S.removing);
    if (S.els.removeBar) S.els.removeBar.classList.toggle('show', S.removing);
    if (S.els.hist) {
      var b = S.els.hist.querySelector('[data-act="remove"]');
      if (b) b.classList.toggle('on', S.removing);
    }
    if (S.removing) {
      var ae = document.activeElement;
      if (ae && ae.blur && ae.closest && ae.closest('[data-ep-id]')) ae.blur();
      hideFmt();
      refreshRemoveBar();
      toast('移除模式：悬停高亮，点击即可移除干扰内容');
    } else {
      hideRemoveHint();
      S.removeBase = null;
      S.removeEl = null;
      S.removeLevel = 0;
    }
  }

  function onRemoveHover(e) {
    if (!S.removing || S.uiHidden) return;
    if (isOurUI(e.target)) { hideRemoveHint(); return; }
    var el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || isOurUI(el)) { hideRemoveHint(); return; }
    if (el !== S.removeBase) { S.removeBase = el; S.removeLevel = 0; }
    S.removeEl = climbTarget(S.removeBase, S.removeLevel);
    showRemoveHint(S.removeEl);
  }

  function onRemoveClick(e) {
    if (!S.removing || S.uiHidden) return;
    if (isOurUI(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    var base = document.elementFromPoint(e.clientX, e.clientY);
    if (!base || isOurUI(base)) base = S.removeBase;
    if (!base) return;
    var el = (base === S.removeBase) ? climbTarget(base, S.removeLevel) : base;
    if (e.altKey) el = climbTarget(el, 1);
    if (!el) return;
    removeElement(el);
    hideRemoveHint();
    S.removeBase = null;
    S.removeEl = null;
    S.removeLevel = 0;
  }

  function removeElement(el) {
    if (!el || !el.parentNode) return;
    if (el === document.body || el === document.documentElement || el.tagName === 'HTML') {
      toast('页面主体不能移除');
      return;
    }
    var rec = {
      id: ++S.removeSeq,
      html: el.outerHTML,
      parent: el.parentNode,
      parentPath: nodePath(el.parentNode),
      next: el.nextSibling,
      path: nodePath(el),
      node: el
    };
    el.parentNode.removeChild(el);
    S.removals.push(rec);
    pushRemoveHistory(rec.id);
    refreshRemoveBar();
    toast('已移除 ' + el.tagName.toLowerCase() + '：Ctrl+Z 可撤销');
  }

  function pushRemoveHistory(recId) {
    S.history = S.history.slice(0, S.hIndex + 1);
    var prev = S.history[S.hIndex], entry = {};
    for (var k in prev) entry[k] = prev[k];
    entry['del:' + recId] = 1;
    S.history.push(entry);
    S.hIndex = S.history.length - 1;
    updateHist();
  }

  function findRemoval(id) {
    for (var i = 0; i < S.removals.length; i++) {
      if (String(S.removals[i].id) === String(id)) return S.removals[i];
    }
    return null;
  }

  function removalParent(rec) {
    if (rec.parent && rec.parent.isConnected) return rec.parent;
    if (rec.parentPath) {
      try {
        var p = document.querySelector(rec.parentPath);
        if (p) return p;
      } catch (e) {}
    }
    return null;
  }

  function insertRemoval(rec) {
    var parent = removalParent(rec);
    if (!parent) return null;
    var tpl = document.createElement('template');
    tpl.innerHTML = rec.html;
    var node = tpl.content.firstChild;
    if (!node) return null;
    if (rec.next && rec.next.parentNode === parent) parent.insertBefore(node, rec.next);
    else parent.appendChild(node);
    rec.node = node;
    return node;
  }

  function applyDelState(id, removed) {
    var rec = findRemoval(id);
    if (!rec) return;
    if (removed) {
      var node = rec.node && rec.node.isConnected ? rec.node : document.querySelector(rec.path);
      if (node && node.parentNode) {
        rec.node = node;
        rec.parent = node.parentNode;
        rec.next = node.nextSibling;
        node.parentNode.removeChild(node);
      }
    } else if (!rec.node || !rec.node.isConnected) {
      insertRemoval(rec);
    }
  }

  function restoreAllRemovals() {
    var count = 0;
    S.history = S.history.slice(0, S.hIndex + 1);
    var prev = S.history[S.hIndex], entry = {};
    for (var k in prev) entry[k] = prev[k];
    for (var i = 0; i < S.removals.length; i++) {
      var rec = S.removals[i];
      if (rec.node && rec.node.isConnected) continue;
      if (insertRemoval(rec)) { delete entry['del:' + rec.id]; count++; }
    }
    if (!count) { toast('没有被移除的元素'); return; }
    S.history.push(entry);
    S.hIndex = S.history.length - 1;
    updateHist();
    refreshRemoveBar();
    toast('已恢复 ' + count + ' 个元素');
  }

  /* ================= 保存 / 导入本页修改 ================= */

  function rawPageKey() {
    return location.origin + location.pathname + location.search;
  }

  /* —— URL 归一化：忽略每次刷新都会变的跟踪 / 缓存参数 —— */

  function looksLikeStamp(v) {
    if (!/^\d{13}$/.test(v)) return false;
    var n = parseInt(v, 10);
    return n >= 978307200000 && n <= 4102444800000; // 2001–2100 的毫秒时间戳
  }

  function isNoiseParam(name, val) {
    if (!name) return false;
    var n = String(name).toLowerCase();
    var v = String(val == null ? '' : val);
    if (NOISE_PARAMS[n]) return true;
    if (n.indexOf('utm_') === 0) return true;
    if (NUMERIC_NOISE[n] && /^\d{5,}$/.test(v)) return true;
    if (looksLikeStamp(v)) return true;
    for (var i = 0; i < S.snapIgnore.length; i++) {
      var pat = S.snapIgnore[i];
      if (!pat) continue;
      if (pat.charAt(pat.length - 1) === '*') {
        if (n.indexOf(pat.slice(0, -1)) === 0) return true;
      } else if (n === pat) return true;
    }
    return false;
  }

  function filterQuery(q) {
    var raw = String(q || '');
    if (raw.charAt(0) === '?') raw = raw.slice(1);
    if (!raw) return '';
    var parts = raw.split('&'), keep = [];
    for (var i = 0; i < parts.length; i++) {
      var pair = parts[i];
      if (!pair) continue;
      var eq = pair.indexOf('=');
      var rawName = eq === -1 ? pair : pair.slice(0, eq);
      var rawVal = eq === -1 ? '' : pair.slice(eq + 1);
      var name = rawName, val = rawVal;
      try { name = decodeURIComponent(rawName.replace(/\+/g, ' ')); } catch (e) {}
      try { val = decodeURIComponent(rawVal.replace(/\+/g, ' ')); } catch (e) {}
      if (isNoiseParam(name, val)) continue;
      keep.push(pair);
    }
    if (!keep.length) return '';
    keep.sort();
    return '?' + keep.join('&');
  }

  function normKeyStr(key) {
    var k = String(key || '');
    var m = /^([a-z][a-z0-9+.\-]*:\/\/[^/?#]*)([^?#]*)(\?.*)?$/i.exec(k);
    if (!m) return k;
    return m[1] + (m[2] || '') + filterQuery(m[3] || '');
  }

  function pageKey() {
    return normKeyStr(rawPageKey());
  }

  function snapIgnoreList() {
    var arr = load(SNAP_IGNORE_KEY, []);
    var out = [];
    if (Object.prototype.toString.call(arr) !== '[object Array]') return out;
    for (var i = 0; i < arr.length; i++) {
      var v = String(arr[i] || '').trim().toLowerCase();
      if (v) out.push(v);
    }
    return out;
  }

  function editSnapIgnore() {
    var msg = '导入快照时，URL 里这些参数会被忽略（逗号分隔，支持前缀 *）。\n\n默认已忽略：trnd、rnd、t、ts、utm_*、gclid 以及 13 位毫秒时间戳等。\n这里只需填你自己站点额外的参数名，留空表示只用默认列表。';
    var v = window.prompt(msg, S.snapIgnore.join(','));
    if (v === null) return;
    var parts = String(v).split(/[,，\s]+/), out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim().toLowerCase();
      if (p && out.indexOf(p) === -1) out.push(p);
    }
    S.snapIgnore = out;
    store(SNAP_IGNORE_KEY, out);
    refreshSnapPanel();
    toast(out.length ? '已设置：额外忽略 ' + out.length + ' 个参数' : '已恢复默认匹配规则');
  }

  function normText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function htmlText(html) {
    try {
      var tpl = document.createElement('template');
      tpl.innerHTML = html || '';
      return normText(tpl.content ? tpl.content.textContent : '');
    } catch (e) { return ''; }
  }

  function tagOfHtml(html) {
    var m = /^\s*<\s*([a-zA-Z][\w-]*)/.exec(html || '');
    return m ? m[1].toLowerCase() : '';
  }

  function cleanHtml(html) {
    try {
      var tpl = document.createElement('template');
      tpl.innerHTML = html || '';
      var nodes = tpl.content.querySelectorAll('*');
      for (var i = 0; i < nodes.length; i++) {
        nodes[i].removeAttribute('data-ep-id');
        nodes[i].removeAttribute('data-ep-img');
        nodes[i].removeAttribute('contenteditable');
        nodes[i].removeAttribute('spellcheck');
      }
      var box = document.createElement('div');
      box.appendChild(tpl.content.cloneNode(true));
      return box.innerHTML;
    } catch (e) { return html; }
  }

  function withEditId(html, id) {
    try {
      var tpl = document.createElement('template');
      tpl.innerHTML = html || '';
      var el = tpl.content.firstElementChild;
      if (!el) return html;
      el.setAttribute('data-ep-id', id);
      var box = document.createElement('div');
      box.appendChild(tpl.content.cloneNode(true));
      return box.innerHTML;
    } catch (e) { return html; }
  }

  function fmtTime(ts) {
    if (!ts) return '';
    try {
      var d = new Date(ts);
      function p(n) { return (n < 10 ? '0' : '') + n; }
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
  }

  function currentEntry() {
    if (S.batch) commitBatch();
    return S.history[S.hIndex] || {};
  }

  function origImageSrc(imgId) {
    var raw = S.imgOriginal[imgId];
    if (!raw) return '';
    try {
      var d = JSON.parse(raw);
      return d && d.src ? String(d.src) : '';
    } catch (e) { return ''; }
  }

  function collectSnapshot() {
    var entry = currentEntry(), snap = {
      v: 1, k: pageKey(), url: location.href, title: document.title,
      at: Date.now(), edits: [], imgs: [], dels: [], count: 0
    };
    for (var key in entry) {
      if (key.indexOf('del:') === 0) {
        var rec = findRemoval(key.slice(4));
        if (!rec || !rec.html) continue;
        snap.dels.push({
          p: rec.path, t: tagOfHtml(rec.html),
          sig: htmlText(rec.html).slice(0, 80), html: cleanHtml(rec.html)
        });
        continue;
      }
      if (key.indexOf('img:') === 0) {
        var imgId = key.slice(4);
        var el = document.querySelector('[data-ep-img="' + imgId + '"]');
        if (!el) continue;
        snap.imgs.push({
          p: nodePath(el), t: el.tagName.toLowerCase(),
          sig: origImageSrc(imgId).slice(0, 260), snap: entry[key]
        });
        continue;
      }
      var node = getEl(key), html = entry[key];
      if (!node || !html) continue;
      snap.edits.push({
        p: nodePath(node), t: node.tagName.toLowerCase(),
        sig: htmlText(S.original[key] || '').slice(0, 80),
        h: cleanHtml(html)
      });
    }
    snap.count = snap.edits.length + snap.imgs.length + snap.dels.length;
    return snap;
  }

  function readSnapIndex() {
    var arr = load(SNAP_INDEX_KEY, []);
    return Object.prototype.toString.call(arr) === '[object Array]' ? arr : [];
  }

  function writeSnapIndex(arr) {
    arr.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    var out = [], seen = {};
    for (var i = 0; i < arr.length; i++) {
      var e = arr[i];
      if (!e || !e.k || seen[e.k]) continue;
      seen[e.k] = 1;
      out.push(e);
    }
    if (out.length > 60) out = out.slice(0, 60);
    store(SNAP_INDEX_KEY, out);
  }

  function upsertSnapIndex(snap) {
    var arr = readSnapIndex(), out = [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && normKeyStr(arr[i].k) !== normKeyStr(snap.k)) out.push(arr[i]);
    }
    out.unshift({ k: snap.k, url: snap.url, title: snap.title, at: snap.at, n: snap.count });
    writeSnapIndex(out);
  }

  // 老快照的 key 里带着 ?trnd=… 之类的参数，读到时就地换成归一化 key
  function migrateSnapshot(snap, oldKey) {
    var nk = normKeyStr(oldKey);
    if (!snap || nk === oldKey) return snap;
    snap.k = nk;
    store(SNAP_PREFIX + nk, snap);
    unstore(SNAP_PREFIX + oldKey);
    upsertSnapIndex(snap);
    return snap;
  }

  function savedSnapshot() {
    var nk = pageKey(), raw = rawPageKey(), keys = [nk];
    if (raw !== nk) keys.push(raw);
    for (var i = 0; i < keys.length; i++) {
      var snap = load(SNAP_PREFIX + keys[i], null);
      if (!snap || typeof snap !== 'object' || !snap.count) continue;
      if (keys[i] !== nk) snap = migrateSnapshot(snap, keys[i]);
      return snap;
    }
    return null;
  }

  // 启动时把索引里带参数的老条目一次性搬家，避免「其他页面还有 N 个」里堆积重复项
  function normalizeSnapIndex() {
    var arr = readSnapIndex(), changed = false;
    for (var i = 0; i < arr.length; i++) {
      var e = arr[i];
      if (!e || !e.k) continue;
      var nk = normKeyStr(e.k);
      if (nk === e.k) continue;
      var snap = load(SNAP_PREFIX + e.k, null);
      if (snap && typeof snap === 'object' && snap.count) {
        snap.k = nk;
        store(SNAP_PREFIX + nk, snap);
        unstore(SNAP_PREFIX + e.k);
      }
      e.k = nk;
      changed = true;
    }
    if (changed) writeSnapIndex(arr);
  }

  function saveSnapshot() {
    var snap = collectSnapshot();
    if (!snap.count) { toast('本页还没有改动，先改点文字或图片吧'); return null; }
    var json;
    try { json = JSON.stringify(snap); } catch (e) { toast('保存失败：数据无法序列化'); return null; }
    if (json.length > SNAP_MAX_CHARS) {
      toast('改动过大（约 ' + Math.round(json.length / 1024) + ' KB），超过单页上限，未保存');
      return null;
    }
    store(SNAP_PREFIX + snap.k, snap);
    upsertSnapIndex(snap);
    toast('已保存 ' + snap.count + ' 处修改：下次打开这个页面可导入');
    refreshSnapPanel();
    return snap;
  }

  function removeSnapshot(key) {
    var nk = normKeyStr(key);
    unstore(SNAP_PREFIX + key);
    if (nk !== key) unstore(SNAP_PREFIX + nk);
    var arr = readSnapIndex(), out = [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && normKeyStr(arr[i].k) !== nk) out.push(arr[i]);
    }
    writeSnapIndex(out);
  }

  function quotePath(p) {
    try { return p ? document.querySelector(p) : null; } catch (e) { return null; }
  }

  function textHit(el, sig) {
    if (!sig) return true;
    if (!el) return false;
    var txt = normText(el.textContent);
    if (!txt) return false;
    if (txt.indexOf(sig) > -1) return true;
    var probe = sig.slice(0, Math.min(24, Math.max(4, Math.floor(sig.length * 0.6))));
    return !!probe && txt.indexOf(probe) > -1;
  }

  function findBySig(sig, tag) {
    if (!sig) return null;
    var list = document.querySelectorAll('[data-ep-id]');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (tag && el.tagName.toLowerCase() !== tag) continue;
      if (textHit(el, sig)) return el;
    }
    return null;
  }

  function resolveTarget(rec) {
    var byPath = quotePath(rec.p);
    var tagOk = !!(byPath && (!rec.t || byPath.tagName.toLowerCase() === rec.t));
    if (tagOk && textHit(byPath, rec.sig)) return byPath;
    var bySig = findBySig(rec.sig, rec.t);
    if (bySig) return bySig;
    if (tagOk && !rec.sig) return byPath;
    return null;
  }

  function imgSrcHit(img, src) {
    if (!img || !src) return false;
    var cur = img.getAttribute('src') || '';
    if (cur === src) return true;
    return src.length > 40 && cur.indexOf(src.slice(0, 40)) === 0;
  }

  function resolveImageTarget(rec) {
    var byPath = quotePath(rec.p), i;
    if (byPath) {
      if (byPath.tagName === 'IMG' && imgSrcHit(byPath, rec.sig)) return byPath;
      if (byPath.tagName === 'PICTURE') {
        var inner = byPath.querySelector('img');
        if (inner && imgSrcHit(inner, rec.sig)) return byPath;
      }
    }
    var imgs = document.querySelectorAll('img');
    for (i = 0; i < imgs.length; i++) {
      if (imgSrcHit(imgs[i], rec.sig)) {
        var host = imgs[i].closest('picture');
        return host && host.hasAttribute('data-ep-img') ? host : imgs[i];
      }
    }
    return null;
  }

  function stripEditable() {
    var marked = document.querySelectorAll('[data-ep-id]');
    for (var i = 0; i < marked.length; i++) marked[i].removeAttribute('contenteditable');
  }

  function ensureBuilt() {
    if (!S.built) {
      buildToolbars();
      bindEvents();
      S.built = true;
    }
    if (!document.body) return;
    markWithin(document.body);
    markImages(document.body);
    if (S.els.hist) S.els.hist.style.display = S.active ? 'flex' : 'none';
    if (!S.active) stripEditable();
  }

  function commitEntry(entry) {
    S.history = S.history.slice(0, S.hIndex + 1);
    S.history.push(entry);
    S.hIndex = S.history.length - 1;
    updateHist();
  }

  function importSnapshot(snap) {
    if (!snap || !snap.count) { toast('本页还没有保存的修改'); return { ok: 0, miss: 0 }; }
    ensureBuilt();
    if (S.batch) commitBatch();
    var entry = {}, cur = S.history[S.hIndex] || {}, k;
    for (k in cur) entry[k] = cur[k];

    var ok = 0, miss = 0, i;
    var edits = snap.edits || [], imgs = snap.imgs || [], dels = snap.dels || [];

    for (i = 0; i < edits.length; i++) {
      var rec = edits[i], el = resolveTarget(rec);
      if (!el) { miss++; continue; }
      var id = el.getAttribute('data-ep-id');
      if (!id) {
        id = 'e' + (++S.seq);
        el.setAttribute('data-ep-id', id);
        S.original[id] = el.outerHTML;
      }
      var html = withEditId(rec.h, id);
      entry[id] = html;
      if (el.outerHTML !== html) el.outerHTML = html;
      ok++;
    }

    for (i = 0; i < imgs.length; i++) {
      var irec = imgs[i], iel = resolveImageTarget(irec);
      if (!iel) { miss++; continue; }
      var iid = iel.getAttribute('data-ep-img');
      if (!iid) {
        iid = 'i' + (++S.imgSeq);
        iel.setAttribute('data-ep-img', iid);
        S.imgOriginal[iid] = snapshotImage(iel);
      }
      applyImageSnapshot(iel, irec.snap);
      entry['img:' + iid] = irec.snap;
      ok++;
    }

    for (i = 0; i < dels.length; i++) {
      var drec = dels[i], victim = resolveTarget(drec);
      if (!victim || !victim.parentNode || victim === document.body) { miss++; continue; }
      var rid = ++S.removeSeq;
      S.removals.push({
        id: rid, html: victim.outerHTML, parent: victim.parentNode,
        parentPath: nodePath(victim.parentNode), next: victim.nextSibling,
        path: nodePath(victim), node: victim
      });
      victim.parentNode.removeChild(victim);
      entry['del:' + rid] = 1;
      ok++;
    }

    if (ok) commitEntry(entry);
    refreshRemoveBar();

    if (S.active) {
      var marked = document.querySelectorAll('[data-ep-id]');
      for (i = 0; i < marked.length; i++) {
        marked[i].setAttribute('contenteditable', 'true');
        marked[i].setAttribute('spellcheck', 'false');
      }
    }

    hideSnapPrompt();
    refreshSnapPanel();

    if (ok) {
      toast('已导入 ' + ok + ' 处修改' + (miss ? '，' + miss + ' 处未匹配到元素' : '') + ' · Ctrl+Z 可撤销');
    } else {
      toast('导入失败：' + miss + ' 处元素都匹配不上，页面可能已改版');
    }
    return { ok: ok, miss: miss };
  }

  function importSaved() {
    var snap = savedSnapshot();
    if (!snap) { toast('本页还没有保存过修改'); return; }
    importSnapshot(snap);
  }

  function deleteSaved() {
    var snap = savedSnapshot();
    if (!snap) { toast('本页还没有保存过修改'); return; }
    removeSnapshot(pageKey());
    hideSnapPrompt();
    refreshSnapPanel();
    toast('已删除本页保存的修改');
  }

  function buildSnapPrompt() {
    if (S.els.snapPrompt) return;
    var d = document.createElement('div');
    d.id = 'ep-snap-prompt';
    d.setAttribute('data-ep-ui', '');
    d.innerHTML =
      '<span>💾</span>' +
      '<span class="ep-snp-txt"></span>' +
      '<button type="button" data-snp="import">导入</button>' +
      '<button type="button" data-snp="later" title="这次先不导入">×</button>';
    document.body.appendChild(d);
    S.els.snapPrompt = d;
    on(d, 'click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-snp]') : null;
      if (!b) return;
      if (b.getAttribute('data-snp') === 'import') importSaved();
      else hideSnapPrompt();
    });
  }

  function showSnapPrompt(snap) {
    if (!snap || !snap.count || S.uiHidden) { hideSnapPrompt(); return; }
    buildSnapPrompt();
    var t = S.els.snapPrompt.querySelector('.ep-snp-txt');
    t.innerHTML = '此页有 <b></b> 处保存的修改<span class="ep-snp-time"></span>';
    t.querySelector('b').textContent = snap.count;
    t.querySelector('.ep-snp-time').textContent = snap.at ? ' · ' + fmtTime(snap.at) : '';
    S.els.snapPrompt.classList.add('show');
    document.body.classList.add('ep-snap-tip');
  }

  function hideSnapPrompt() {
    if (S.els.snapPrompt) S.els.snapPrompt.classList.remove('show');
    document.body.classList.remove('ep-snap-tip');
  }

  function buildSnapPanel() {
    if (S.els.snap) return;
    var p = document.createElement('div');
    p.id = 'ep-snap';
    p.setAttribute('data-ep-ui', '');
    p.innerHTML =
      '<h5>保存 / 导入本页修改</h5>' +
      '<div class="ep-snp-sub">把当前改动存在本地，下次打开这个页面就能一键还原。</div>' +
      '<div class="ep-snp-rule" data-snp="rule"></div>' +
      '<div class="ep-snp-now">当前改动 <b class="ep-snp-count">0</b> 处</div>' +
      '<div class="ep-snp-actions">' +
      '<button type="button" class="primary" data-snp="save">保存快照</button>' +
      '<button type="button" data-snp="import">导入已存</button>' +
      '</div>' +
      '<div class="ep-snp-saved">' +
      '<div class="ep-snp-meta"></div>' +
      '<div class="ep-snp-row">' +
      '<button type="button" class="primary" data-snp="apply">导入</button>' +
      '<button type="button" data-snp="delete">删除</button>' +
      '<button type="button" data-snp="close">关闭</button>' +
      '</div>' +
      '</div>' +
      '<label class="ep-snp-auto"><input type="checkbox" data-snp="auto"> 打开页面时自动导入</label>' +
      '<div class="ep-snp-foot"></div>';
    document.body.appendChild(p);
    S.els.snap = p;

    on(p, 'click', function (e) {
      var ruleEl = e.target && e.target.closest ? e.target.closest('[data-snp="rule"]') : null;
      if (ruleEl) { editSnapIgnore(); return; }
      var act = e.target && e.target.getAttribute ? e.target.getAttribute('data-snp') : null;
      if (!act && e.target.closest) {
        var b = e.target.closest('button[data-snp]');
        act = b ? b.getAttribute('data-snp') : null;
      }
      if (!act) return;
      if (act === 'save') saveSnapshot();
      else if (act === 'import' || act === 'apply') importSaved();
      else if (act === 'delete') deleteSaved();
      else if (act === 'wipe') {
        if (window.confirm('清空所有页面保存的修改快照？此操作不可恢复。')) wipeAllSnapshots();
      } else if (act === 'auto') return;
      else closeSnapPanel();
    });
    on(p, 'change', function (e) {
      var input = e.target;
      if (!input || !input.getAttribute || input.getAttribute('data-snp') !== 'auto') return;
      S.snapAuto = !!input.checked;
      store(SNAP_AUTO_KEY, S.snapAuto);
      toast(S.snapAuto ? '已开启：打开页面会自动导入保存的修改' : '已关闭自动导入');
    });
  }

  function refreshSnapPanel() {
    var p = S.els.snap;
    if (!p) return;
    var now = collectSnapshot();
    var countEl = p.querySelector('.ep-snp-count');
    if (countEl) countEl.textContent = now.count;
    var saveBtn = p.querySelector('[data-snp="save"]');
    if (saveBtn) saveBtn.disabled = now.count === 0;

    var saved = savedSnapshot();
    var rule = p.querySelector('.ep-snp-rule');
    if (rule) {
      rule.innerHTML = '匹配 <b>同域名 + 同路径</b>，已忽略 trnd / t / utm_* 等跟踪参数';
      if (S.snapIgnore.length) {
        var sp = document.createElement('span');
        sp.textContent = '，外加 ' + S.snapIgnore.join('、');
        rule.appendChild(sp);
      }
      var sp2 = document.createElement('span');
      sp2.textContent = ' · 点击调整';
      rule.appendChild(sp2);
    }
    var meta = p.querySelector('.ep-snp-meta');
    var applyBtn = p.querySelector('[data-snp="apply"]');
    var delBtn = p.querySelector('[data-snp="delete"]');
    var auto = p.querySelector('[data-snp="auto"]');
    if (meta) {
      meta.textContent = saved
        ? '已保存 ' + saved.count + ' 处（' + fmtTime(saved.at) + '）'
        : '本页还没有保存过修改';
    }
    if (applyBtn) applyBtn.disabled = !saved;
    if (delBtn) delBtn.disabled = !saved;
    if (auto) auto.checked = !!S.snapAuto;

    var foot = p.querySelector('.ep-snp-foot');
    if (foot) {
      var total = readSnapIndex().length;
      var others = total - (saved ? 1 : 0);
      if (others > 0) {
        foot.innerHTML = '其他页面还有 <b>' + others + '</b> 个快照 · <button type="button" data-snp="wipe">全部清空</button>';
      } else {
        foot.innerHTML = '快照只存在本机浏览器里，不会上传。';
      }
    }
  }

  function openSnapPanel() {
    if (!S.els.snap) buildSnapPanel();
    if (S.removing) setRemoving(false);
    closeSettings();
    var p = S.els.snap;
    refreshSnapPanel();
    p.classList.add('show');
    var btn = S.els.launcher;
    if (btn && getComputedStyle(btn).display !== 'none') {
      var r = btn.getBoundingClientRect();
      var left = Math.min(Math.max(8, r.right - p.offsetWidth), Math.max(8, window.innerWidth - p.offsetWidth - 8));
      var top = r.top - p.offsetHeight - 10;
      if (top < 8) top = Math.min(r.bottom + 10, window.innerHeight - p.offsetHeight - 8);
      p.style.left = left + 'px';
      p.style.top = top + 'px';
      p.style.right = 'auto';
      p.style.bottom = 'auto';
    }
  }

  function closeSnapPanel() {
    if (S.els.snap) S.els.snap.classList.remove('show');
  }

  function wipeAllSnapshots() {
    var arr = readSnapIndex();
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].k) unstore(SNAP_PREFIX + arr[i].k);
    }
    store(SNAP_INDEX_KEY, []);
    hideSnapPrompt();
    refreshSnapPanel();
    toast('已清空全部 ' + arr.length + ' 个快照');
  }

  /* ================= 截图 ================= */

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function raf2() {
    return new Promise(function (resolve) {
      requestAnimationFrame(function () { requestAnimationFrame(function () { resolve(); }); });
    });
  }

  function shotSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  }

  function scrollToInstant(x, y) {
    try {
      window.scrollTo({ left: x, top: y, behavior: 'instant' });
    } catch (e) {
      window.scrollTo(x, y);
    }
    if (Math.abs(window.pageYOffset - y) > 2) {
      try {
        document.documentElement.scrollTop = y;
        if (document.body) document.body.scrollTop = y;
      } catch (err) {}
    }
  }

  function buildShotMenu() {
    if (S.els.shotMenu) return;
    var m = document.createElement('div');
    m.id = 'ep-shot-menu';
    m.setAttribute('data-ep-ui', '');
    m.innerHTML =
      '<button type="button" data-shot="view">截取当前视窗</button>' +
      '<button type="button" data-shot="full">截取整张网页</button>' +
      '<p class="ep-shot-tip">首次使用需在弹窗中选择「此标签页」，并允许共享。</p>';
    document.body.appendChild(m);
    S.els.shotMenu = m;
    on(m, 'click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-shot]') : null;
      if (!b) return;
      runShot(b.getAttribute('data-shot') === 'full');
    });
  }

  function openShotMenu() {
    if (!S.els.shotMenu) buildShotMenu();
    var m = S.els.shotMenu;
    if (m.classList.contains('show')) { closeShotMenu(); return; }
    m.classList.add('show');
    var btn = S.els.launcher;
    if (btn && getComputedStyle(btn).display !== 'none') {
      var r = btn.getBoundingClientRect();
      var left = Math.min(Math.max(8, r.right - m.offsetWidth), Math.max(8, window.innerWidth - m.offsetWidth - 8));
      var top = r.top - m.offsetHeight - 10;
      if (top < 8) top = Math.min(r.bottom + 10, window.innerHeight - m.offsetHeight - 8);
      m.style.left = left + 'px';
      m.style.top = top + 'px';
    }
  }

  function closeShotMenu() {
    if (S.els.shotMenu) S.els.shotMenu.classList.remove('show');
  }

  function runShot(full) {
    if (S.shotBusy) { toast('正在截图，请稍候'); return; }
    if (!shotSupported()) { toast('当前浏览器不支持截图，请使用 Chrome / Edge'); return; }
    S.shotBusy = true;
    closeShotMenu();
    var shotBtn = S.els.launcher && S.els.launcher.querySelector('.ep-shot');
    if (shotBtn) shotBtn.classList.add('busy');

    var stream = null;
    var options = {
      video: { frameRate: 30, displaySurface: 'browser' },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include'
    };

    navigator.mediaDevices.getDisplayMedia(options).then(function (s) {
      stream = s;
      return captureStream(stream, !!full);
    }).then(function (result) {
      showShotPreview(result);
      toast(full ? '整页截图完成' : '视窗截图完成');
    }).catch(function (err) {
      var name = err && err.name;
      if (name === 'NotAllowedError' || name === 'AbortError') toast('已取消截图');
      else if (name === 'NotFoundError') toast('没有捕获到可用画面');
      else toast('截图失败：' + ((err && err.message) || '未知错误'));
    }).then(function () {
      S.shotBusy = false;
      if (shotBtn) shotBtn.classList.remove('busy');
      if (stream) {
        try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      }
    });
  }

  function waitForVideo(video) {
    return new Promise(function (resolve, reject) {
      var start = Date.now();
      (function poll() {
        if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) return resolve();
        if (Date.now() - start > 6000) return reject(new Error('未获取到画面，请选择当前标签页'));
        setTimeout(poll, 60);
      })();
    });
  }

  function drawVideo(video) {
    var c = document.createElement('canvas');
    c.width = video.videoWidth || window.innerWidth;
    c.height = video.videoHeight || window.innerHeight;
    var ctx = c.getContext('2d');
    ctx.drawImage(video, 0, 0, c.width, c.height);
    return c;
  }

  function grabFrame(video) {
    return new Promise(function (resolve) {
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        try { resolve(drawVideo(video)); } catch (e) { resolve(drawVideo(video)); }
      }
      try {
        if (typeof video.requestVideoFrameCallback === 'function') {
          video.requestVideoFrameCallback(finish);
          setTimeout(finish, 400);
        } else {
          setTimeout(finish, 200);
        }
      } catch (e) { finish(); }
    });
  }

  function hideFixedEls() {
    var all = document.body.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.hasAttribute('data-ep-ui')) continue;
      if (el.tagName === 'HTML' || el.tagName === 'BODY') continue;
      var cs;
      try { cs = getComputedStyle(el); } catch (e) { continue; }
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      S.fixedHidden.push({
        el: el,
        value: el.style.getPropertyValue('visibility'),
        prio: el.style.getPropertyPriority('visibility')
      });
      el.style.setProperty('visibility', 'hidden', 'important');
    }
  }

  function restoreFixedEls() {
    for (var i = 0; i < S.fixedHidden.length; i++) {
      var it = S.fixedHidden[i];
      try {
        if (it.value) it.el.style.setProperty('visibility', it.value, it.prio);
        else it.el.style.removeProperty('visibility');
      } catch (e) {}
    }
    S.fixedHidden = [];
  }

  function captureFull(video, originX, streamState) {
    var vh = window.innerHeight, vw = window.innerWidth;
    var docEl = document.documentElement;
    var totalH = Math.max(docEl.scrollHeight, document.body.scrollHeight, docEl.offsetHeight, vh);
    var scale = (video.videoWidth || vw) / vw;
    var out = document.createElement('canvas');
    out.width = Math.round(vw * scale);
    out.height = Math.round(totalH * scale);
    var ctx = out.getContext('2d');
    var steps = Math.ceil(totalH / Math.max(1, vh));
    var y = 0, step = 0;

    function next() {
      if (step > 90) return Promise.resolve(out);
      if (streamState && streamState.ended) return Promise.reject(new Error('共享已停止，截图中断'));
      scrollToInstant(originX, y);
      document.title = '截图中 ' + Math.min(step + 1, steps) + '/' + steps;
      return raf2().then(function () {
        return wait(step === 0 ? 110 : 130);
      }).then(function () {
        return grabFrame(video);
      }).then(function (frame) {
        var actualY = window.pageYOffset;
        var offset = Math.round(actualY * (frame.height / vh));
        var limit = out.height - offset;
        if (limit > 0) {
          var sh = Math.min(frame.height, limit);
          ctx.drawImage(frame, 0, 0, frame.width, sh, 0, offset, out.width, sh);
        }
        step++;
        if (step === 1) hideFixedEls();
        var nextY = actualY + vh;
        if (nextY >= totalH - 2) return out;
        y = nextY;
        return next();
      });
    }
    return next();
  }

  function captureStream(stream, full) {
    var streamState = { ended: false };
    try {
      (stream.getVideoTracks() || []).forEach(function (t) {
        t.addEventListener('ended', function () { streamState.ended = true; });
      });
    } catch (e) {}

    var video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.srcObject = stream;
    video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    (document.body || document.documentElement).appendChild(video);

    var originX = window.pageXOffset, originY = window.pageYOffset;
    var title = document.title;
    var wasHidden = S.uiHidden;

    function cleanup() {
      try { scrollToInstant(originX, originY); } catch (e) {}
      restoreFixedEls();
      try { document.title = title; } catch (e) {}
      setUiHidden(wasHidden, 0, true);
      if (video.parentNode) video.parentNode.removeChild(video);
    }

    return video.play().catch(function () {}).then(function () {
      return waitForVideo(video);
    }).then(function () {
      setUiHidden(true, 0, true);
      return raf2().then(function () { return wait(80); });
    }).then(function () {
      if (!full) return grabFrame(video);
      return captureFull(video, originX, streamState);
    }).then(function (result) {
      cleanup();
      return { canvas: result };
    }, function (err) {
      cleanup();
      throw err;
    });
  }

  function buildShotLayer() {
    if (S.els.shotLayer) return;
    var layer = document.createElement('div');
    layer.id = 'ep-shot-layer';
    layer.setAttribute('data-ep-ui', '');
    layer.innerHTML =
      '<div id="ep-shot-preview">' +
        '<div class="ep-shot-head"><span class="ep-shot-title">截图预览</span><span class="ep-shot-meta"></span></div>' +
        '<img alt="截图预览" title="点击在新标签页查看原图">' +
        '<div class="ep-shot-foot">' +
          '<button type="button" class="primary" data-shot-act="save">保存 PNG</button>' +
          '<button type="button" data-shot-act="copy">复制到剪贴板</button>' +
          '<span class="ep-shot-grow"></span>' +
          '<button type="button" data-shot-act="close">关闭</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(layer);
    S.els.shotLayer = layer;
    on(layer, 'click', function (e) {
      if (e.target === layer) { closeShotPreview(); return; }
      if (e.target.tagName === 'IMG' && S.shotUrl) {
        try { window.open(S.shotUrl, '_blank'); } catch (err) {}
        return;
      }
      var b = e.target.closest ? e.target.closest('button[data-shot-act]') : null;
      if (!b) return;
      var act = b.getAttribute('data-shot-act');
      if (act === 'save') downloadShot();
      else if (act === 'copy') copyShot();
      else closeShotPreview();
    });
    on(layer, 'mousedown', function (e) { if (e.target === layer) e.preventDefault(); }, true);
  }

  function showShotPreview(result) {
    if (!result || !result.canvas) return;
    if (!S.els.shotLayer) buildShotLayer();
    var canvas = result.canvas;
    var layer = S.els.shotLayer;
    var finish = function (blob) {
      if (!blob) { toast('截图生成失败'); return; }
      if (S.shotUrl) { try { URL.revokeObjectURL(S.shotUrl); } catch (e) {} }
      S.shotBlob = blob;
      S.shotUrl = URL.createObjectURL(blob);
      layer.querySelector('img').src = S.shotUrl;
      layer.querySelector('.ep-shot-meta').textContent = canvas.width + ' × ' + canvas.height + ' px';
      layer.classList.add('show');
    };
    if (canvas.toBlob) canvas.toBlob(finish, 'image/png');
    else {
      try {
        var data = canvas.toDataURL('image/png');
        var bin = atob(data.split(',')[1]);
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        finish(new Blob([arr], { type: 'image/png' }));
      } catch (e) { toast('截图生成失败'); }
    }
  }

  function closeShotPreview() {
    if (S.els.shotLayer) S.els.shotLayer.classList.remove('show');
  }

  function shotFileName() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    var host = (location.hostname || 'page').replace(/[^\w.-]/g, '');
    return 'screenshot-' + host + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.png';
  }

  function downloadShot() {
    if (!S.shotBlob || !S.shotUrl) { toast('没有可保存的截图'); return; }
    var a = document.createElement('a');
    a.href = S.shotUrl;
    a.download = shotFileName();
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 0);
    toast('已开始保存 PNG');
  }

  function copyShot() {
    if (!S.shotBlob) { toast('没有可复制的截图'); return; }
    if (!navigator.clipboard || typeof window.ClipboardItem !== 'function') {
      toast('当前浏览器不支持复制图片，请使用保存');
      return;
    }
    navigator.clipboard.write([new ClipboardItem({ 'image/png': S.shotBlob })]).then(function () {
      toast('已复制到剪贴板');
    }, function () {
      toast('复制失败，请改用保存 PNG');
    });
  }

  function updateLauncher() {
    var btn = S.els.launcher;
    if (!btn) return;
    btn.classList.toggle('on', !!S.active);
    btn.querySelector('.ep-ico').textContent = S.active ? '✓' : '✎';
    btn.querySelector('.ep-txt').textContent = S.active ? '完成编辑' : '编辑文字';
    btn.title = S.active ? '退出编辑（Alt+Shift+E）' : '编辑网页文字（Alt+Shift+E）';
  }

  function buildToolbars() {
    var hist = document.createElement('div');
    hist.id = 'ep-history';
    hist.setAttribute('data-ep-ui', '');
    hist.innerHTML =
      '<span class="ep-drag" title="拖动工具栏">⠿</span>' +
      '<button data-act="undo" type="button" title="撤销（Ctrl+Z）">↶ 撤销</button>' +
      '<button data-act="redo" type="button" title="重做（Ctrl+Shift+Z）">↷ 重做</button>' +
      '<span class="ep-sep"></span>' +
      '<button data-act="remove" type="button" title="移除元素：点选干扰内容（Alt+Shift+R）">🗑 移除元素</button>' +
      '<span class="ep-sep"></span>' +
      '<button data-act="save" type="button" title="保存本页修改，下次打开可导入（Alt+Shift+P）">💾 保存</button>' +
      '<span class="ep-sep"></span>' +
      '<button data-act="done" type="button" title="完成编辑（Esc）">✓ 完成</button>' +
      '<span class="ep-count">修改 0 处</span>' +
      '<span class="ep-hint">点击文字直接改 · 可保存修改，刷新后导入</span>';
    document.body.appendChild(hist);
    S.els.hist = hist;

    var fmt = document.createElement('div');
    fmt.id = 'ep-format';
    fmt.setAttribute('data-ep-ui', '');
    fmt.innerHTML =
      '<button data-fmt="small" type="button" title="减小字号">A−</button>' +
      '<span class="ep-size">字号</span>' +
      '<button data-fmt="large" type="button" title="增大字号">A＋</button>' +
      '<span class="ep-sep"></span>' +
      '<button data-fmt="bold" type="button" title="粗体（Ctrl+B）"><b>B</b></button>' +
      '<button data-fmt="italic" type="button" title="斜体（Ctrl+I）"><i>I</i></button>' +
      '<button data-fmt="underline" type="button" title="下划线（Ctrl+U）"><u>U</u></button>' +
      '<button data-fmt="strike" type="button" title="删除线"><s>S</s></button>' +
      '<span class="ep-sep"></span>' +
      '<input type="color" data-color="fg" value="#20242a" title="文字颜色">' +
      '<input type="color" data-color="bg" value="#ffe08a" title="背景颜色">' +
      '<button data-fmt="clear" type="button" title="清除颜色">清除色</button>' +
      '<button data-fmt="restore" type="button" title="还原选中文字的原始格式">还原</button>';
    document.body.appendChild(fmt);
    S.els.fmt = fmt;

    var t = document.createElement('div');
    t.id = 'ep-toast';
    t.setAttribute('data-ep-ui', '');
    document.body.appendChild(t);
    S.els.toast = t;

    buildRemoveUI();
  }

  function candidate(el) {
    if (!el || el.nodeType !== 1) return false;
    if (SKIP[el.tagName]) return false;
    if (el.getAttribute('data-ep-ui') !== null) return false;
    if (el.closest('[data-ep-ui]')) return false;
    if (el.closest('[contenteditable="true"],[contenteditable=""]')) return false;
    if (el.getClientRects().length === 0) return false;
    var txt = '';
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) txt += n.nodeValue;
    }
    if (!txt.replace(/\s/g, '')) return false;
    for (var i = 0; i < el.children.length; i++) {
      if (!INLINE[el.children[i].tagName]) return false;
    }
    return true;
  }

  function markWithin(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.closest && root.closest('[data-ep-ui]')) return;
    var list = [root];
    var descendants = root.querySelectorAll('*');
    for (var i = 0; i < descendants.length; i++) list.push(descendants[i]);
    for (var j = 0; j < list.length; j++) {
      var el = list[j];
      if (el.hasAttribute('data-ep-id')) continue;
      if (!candidate(el)) continue;
      if (el.parentElement && el.parentElement.closest('[data-ep-id]')) continue;
      var id = 'e' + (++S.seq);
      el.setAttribute('data-ep-id', id);
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('spellcheck', 'false');
      S.original[id] = el.outerHTML;
    }
  }

  function snapshotImage(el) {
    var img = el.tagName === 'IMG' ? el : el.querySelector('img');
    var data = {
      src: img ? img.getAttribute('src') : null,
      srcset: img ? img.getAttribute('srcset') : null,
      sources: []
    };
    if (el.tagName === 'PICTURE') {
      var sources = el.querySelectorAll('source');
      for (var i = 0; i < sources.length; i++) data.sources.push(sources[i].getAttribute('srcset'));
    }
    return JSON.stringify(data);
  }

  function applyImageSnapshot(el, json) {
    var data;
    try { data = JSON.parse(json); } catch (e) { return; }
    var img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (!img) return;
    if (data.src === null) img.removeAttribute('src');
    else img.setAttribute('src', data.src);
    if (data.srcset === null) img.removeAttribute('srcset');
    else img.setAttribute('srcset', data.srcset);
    if (el.tagName === 'PICTURE' && data.sources) {
      var sources = el.querySelectorAll('source');
      for (var i = 0; i < sources.length && i < data.sources.length; i++) {
        var v = data.sources[i];
        if (v === null) sources[i].removeAttribute('srcset');
        else sources[i].setAttribute('srcset', v);
      }
    }
  }

  function markImages(root) {
    if (!root || root.nodeType !== 1) return;
    var list = [];
    if (root.tagName === 'IMG') list.push(root);
    var imgs = root.querySelectorAll ? root.querySelectorAll('img') : [];
    for (var i = 0; i < imgs.length; i++) list.push(imgs[i]);
    for (var j = 0; j < list.length; j++) {
      var img = list[j];
      if (!img || img.tagName !== 'IMG') continue;
      if (img.closest('[data-ep-ui]')) continue;
      var host = img.closest('[contenteditable="true"]');
      if (host && !host.hasAttribute('data-ep-id')) continue;
      if (img.getClientRects().length === 0) continue;
      if (img.width < 8 && img.height < 8) continue;
      var target = img.closest('picture') || img;
      if (target.hasAttribute('data-ep-img')) continue;
      var id = 'i' + (++S.imgSeq);
      target.setAttribute('data-ep-img', id);
      S.imgOriginal[id] = snapshotImage(target);
    }
  }

  function closestEdit(node) {
    if (!node) return null;
    if (node.nodeType === 3) node = node.parentElement;
    return node && node.nodeType === 1 ? node.closest('[data-ep-id]') : null;
  }
  function getEl(id) {
    return document.querySelector('[data-ep-id="' + id + '"]');
  }
  function currentHTML(id) {
    var el = getEl(id);
    return el ? el.outerHTML : S.original[id];
  }
  function collectIds() {
    var ids = {};
    for (var i = 0; i < S.history.length; i++) {
      for (var k in S.history[i]) ids[k] = 1;
    }
    return ids;
  }

  function updateHist() {
    if (!S.els.hist) return;
    var undoBtn = S.els.hist.querySelector('[data-act="undo"]');
    var redoBtn = S.els.hist.querySelector('[data-act="redo"]');
    undoBtn.disabled = S.hIndex === 0;
    redoBtn.disabled = S.hIndex >= S.history.length - 1;
    S.els.hist.querySelector('.ep-count').textContent = '修改 ' + S.hIndex + ' 处';
  }

  function pushHistory(id, html) {
    S.history = S.history.slice(0, S.hIndex + 1);
    var prev = S.history[S.hIndex], entry = {};
    for (var k in prev) entry[k] = prev[k];
    entry[id] = html;
    S.history.push(entry);
    S.hIndex = S.history.length - 1;
    S.seen[id] = html;
    updateHist();
  }

  function commitBatch() {
    clearTimeout(S.batchTimer);
    var b = S.batch;
    S.batch = null;
    if (b && b.id && b.before !== b.after) pushHistory(b.id, b.after);
  }

  function pushImageHistory(id, snapshot) {
    S.history = S.history.slice(0, S.hIndex + 1);
    var prev = S.history[S.hIndex], entry = {};
    for (var k in prev) entry[k] = prev[k];
    entry['img:' + id] = snapshot;
    S.history.push(entry);
    S.hIndex = S.history.length - 1;
    updateHist();
  }

  function applyState(index) {
    var target = S.history[index], ids = collectIds();
    var focusedId = null;
    if (S.active) {
      try {
        var ae = document.activeElement;
        if (ae && ae.closest && ae.closest('[data-ep-id]')) focusedId = ae.getAttribute('data-ep-id');
      } catch (e) {}
    }
    for (var id in ids) {
      if (id.indexOf('del:') === 0) {
        applyDelState(id.slice(4), !!target[id]);
        continue;
      }
      if (id.indexOf('img:') === 0) {
        var imgId = id.slice(4);
        var imgEl = document.querySelector('[data-ep-img="' + imgId + '"]');
        if (!imgEl) continue;
        var snap = target[id] || S.imgOriginal[imgId];
        if (snap) applyImageSnapshot(imgEl, snap);
        continue;
      }
      var el = getEl(id);
      if (!el) continue;
      var html = target[id] || S.original[id];
      if (el.outerHTML !== html) el.outerHTML = html;
    }
    S.selEl = null;
    hideFmt();
    refreshRemoveBar();

    if (focusedId && S.active) {
      var back = getEl(focusedId);
      if (back) {
        try {
          back.focus({ preventScroll: true });
          var r = document.createRange();
          r.selectNodeContents(back);
          r.collapse(false);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
        } catch (e) {}
      }
    }
  }

  function undo() {
    if (S.batch) commitBatch(); // 先把还在合并中的这次输入落库，否则刚打完字就按 Ctrl+Z 会没反应
    if (S.hIndex > 0) { applyState(--S.hIndex); updateHist(); }
  }
  function redo() {
    if (S.batch) commitBatch();
    if (S.hIndex < S.history.length - 1) { applyState(++S.hIndex); updateHist(); }
  }

  function hideFmt() { if (S.els.fmt) S.els.fmt.style.display = 'none'; }

  function saveRange() {
    var sel = window.getSelection();
    if (sel && sel.rangeCount) {
      try { S.lastRange = sel.getRangeAt(0).cloneRange(); } catch (e) {}
    }
  }
  function restoreRange() {
    if (!S.lastRange) return;
    try {
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(S.lastRange);
    } catch (e) {}
  }
  function sizeLabel() {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return '字号';
    var r = sel.getRangeAt(0);
    var root = r.commonAncestorContainer;
    var host = root && root.nodeType === 3 ? root.parentElement : root;
    if (!host || !host.querySelectorAll) return '字号';
    var sizes = {}, any = false;
    var walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT, null);
    var node = walker.nextNode();
    while (node) {
      if (node.nodeValue && node.nodeValue.replace(/\s/g, '')) {
        try {
          if (r.intersectsNode(node)) {
            any = true;
            var p = node.parentElement;
            var v = Math.round(parseFloat(getComputedStyle(p).fontSize) || 16);
            sizes[v] = 1;
          }
        } catch (e) {}
      }
      node = walker.nextNode();
    }
    var keys = Object.keys(sizes);
    if (!any) return '字号';
    return keys.length > 1 ? 'Mixed' : keys[0] + 'px';
  }

  function checkSelection(e) {
    if (!S.active || S.suppress || S.removing) return;
    if (e && e.target && e.target.closest && e.target.closest('[data-ep-ui]')) return;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed || !sel.toString().trim()) { hideFmt(); return; }
    var r = sel.getRangeAt(0);
    var el = closestEdit(r.commonAncestorContainer);
    if (!el || !document.body.contains(el)) { hideFmt(); return; }
    S.selEl = el;
    saveRange();
    var rect = r.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) { hideFmt(); return; }
    var fmt = S.els.fmt;
    fmt.style.display = 'flex';
    var w = fmt.offsetWidth, h = fmt.offsetHeight;
    var left = Math.min(Math.max(8, rect.left + rect.width / 2 - w / 2), Math.max(8, window.innerWidth - w - 8));
    var top = rect.top - h - 10;
    if (top < 8) top = rect.bottom + 10;
    fmt.style.left = left + 'px';
    fmt.style.top = top + 'px';
    fmt.querySelector('.ep-size').textContent = sizeLabel();
  }

  function applyFormat(fn) {
    if (S.batch) commitBatch();
    restoreRange();
    var sel = window.getSelection();
    var el = (S.selEl && document.body.contains(S.selEl)) ? S.selEl : closestEdit(sel && sel.anchorNode);
    if (!el) return;
    var id = el.getAttribute('data-ep-id');
    var before = el.outerHTML;
    S.suppress = true;
    try { fn(); } catch (err) { if (window.console) console.warn('ep-format:', err); }
    S.suppress = false;
    var after = el.outerHTML;
    if (after !== before) { S.formatCount++; pushHistory(id, after); }
    saveRange();
    checkSelection();
  }

  function changeSize(delta) {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    var baseNode = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode;
    if (!baseNode || !baseNode.nodeType) return;
    var base = parseFloat(getComputedStyle(baseNode).fontSize) || 16;
    var next = Math.max(10, Math.min(72, Math.round(base + delta)));
    applyFormat(function () {
      var s = window.getSelection();
      if (!s || !s.rangeCount) return;
      var range = s.getRangeAt(0);
      var frag = range.extractContents();
      var span = document.createElement('span');
      span.style.fontSize = next + 'px';
      span.appendChild(frag);
      range.insertNode(span);
      var nr = document.createRange();
      nr.selectNodeContents(span);
      s.removeAllRanges();
      s.addRange(nr);
    });
  }

  function clearColors() {
    applyFormat(function () {
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      var r = sel.getRangeAt(0), el = closestEdit(sel.anchorNode);
      if (!el) return;
      var all = el.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) {
        var n = all[i];
        if (!r.intersectsNode(n)) continue;
        if (n.style) { n.style.color = ''; n.style.backgroundColor = ''; }
        if (n.hasAttribute('color')) n.removeAttribute('color');
      }
    });
  }

  function restoreOriginal() {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    var el = closestEdit(sel.anchorNode);
    if (!el) return;
    var plain = sel.toString();
    applyFormat(function () {
      document.execCommand('removeFormat', false, null);
      var s = window.getSelection();
      if (!s || !s.rangeCount) return;
      var r = s.getRangeAt(0);
      r.deleteContents();
      r.insertNode(document.createTextNode(plain));
      r.collapse(false);
    });
  }

  function onFocus(e) {
    if (!S.active || S.suppress) return;
    var el = closestEdit(e.target);
    if (!el) return;
    if (S.batch) commitBatch();
    var id = el.getAttribute('data-ep-id');
    if (S.seen[id] === undefined) S.seen[id] = el.outerHTML;
    S.batch = { id: id, before: el.outerHTML, after: el.outerHTML };
  }

  function onInput(e) {
    if (!S.active || S.suppress) return;
    var el = closestEdit(e.target);
    if (!el) return;
    var id = el.getAttribute('data-ep-id');
    if (!S.batch || S.batch.id !== id) {
      if (S.batch) commitBatch();
      if (S.seen[id] === undefined) S.seen[id] = S.original[id];
      S.batch = { id: id, before: S.seen[id], after: el.outerHTML };
    }
    S.batch.after = el.outerHTML;
    clearTimeout(S.batchTimer);
    S.batchTimer = setTimeout(commitBatch, 700);
  }

  function onClick(e) {
    if (!S.active || S.removing) return;
    var t = e.target;
    if (!t || !t.closest) return;
    var img = t.closest('img');
    if (img && !e.altKey) {
      var imgTarget = img.closest('[data-ep-img]');
      if (imgTarget) {
        e.preventDefault();
        e.stopPropagation();
        openImagePicker(imgTarget);
        return;
      }
    }
    var hit = t.closest('a,button,summary,label');
    if (hit && hit.closest('[data-ep-id]') && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function onKeyDown(e) {
    if (e.altKey && e.shiftKey) {
      var shortcut = (e.key || '').toLowerCase();
      if (shortcut === 'e' || e.code === 'KeyE') {
        e.preventDefault();
        toggle();
        return;
      }
      if (shortcut === 'h' || e.code === 'KeyH') {
        e.preventDefault();
        setUiHidden(!S.uiHidden);
        return;
      }
      if (shortcut === 's' || e.code === 'KeyS') {
        e.preventDefault();
        runShot(false);
        return;
      }
      if (shortcut === 'r' || e.code === 'KeyR') {
        e.preventDefault();
        if (!S.active) setActive(true);
        setRemoving(!S.removing);
        return;
      }
      if (shortcut === 'p' || e.code === 'KeyP') {
        e.preventDefault();
        if (S.els.snap && S.els.snap.classList.contains('show')) closeSnapPanel();
        else openSnapPanel();
        return;
      }
    }
    if (e.key === 'Escape' && !e.altKey) {
      if (S.els.snap && S.els.snap.classList.contains('show')) {
        e.preventDefault();
        closeSnapPanel();
        return;
      }
      if (S.els.shotMenu && S.els.shotMenu.classList.contains('show')) {
        e.preventDefault();
        closeShotMenu();
        return;
      }
      if (S.els.shotLayer && S.els.shotLayer.classList.contains('show')) {
        e.preventDefault();
        closeShotPreview();
        return;
      }
    }
    if (!S.active) return;
    if (S.removing) {
      if (e.key === 'Escape') { e.preventDefault(); setRemoving(false); return; }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        S.removeLevel = Math.max(0, S.removeLevel + (e.key === 'ArrowUp' ? 1 : -1));
        S.removeEl = climbTarget(S.removeBase, S.removeLevel);
        if (S.removeEl) showRemoveHint(S.removeEl);
        return;
      }
    }
    if (e.key === 'Escape' && S.els.image && S.els.image.classList.contains('show')) {
      e.preventDefault();
      closeImagePicker();
      return;
    }
    if (e.key === 'Escape') {
      var ae = document.activeElement;
      if (ae && ae.closest && ae.closest('[data-ep-id]')) { e.preventDefault(); setActive(false); }
      return;
    }
    var mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    var ae2 = document.activeElement;
    var inEdit = ae2 && ae2.closest && ae2.closest('[data-ep-id]');
    if (ae2 && (ae2.tagName === 'INPUT' || ae2.tagName === 'TEXTAREA' || ae2.tagName === 'SELECT')) return;
    if (!inEdit && !S.removing && !S.active) return;
    var k = (e.key || '').toLowerCase();
    if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if (k === 'y') { e.preventDefault(); redo(); }
    else if (k === 'b') { e.preventDefault(); applyFormat(function () { document.execCommand('bold', false, null); }); }
    else if (k === 'i') { e.preventDefault(); applyFormat(function () { document.execCommand('italic', false, null); }); }
    else if (k === 'u') { e.preventDefault(); applyFormat(function () { document.execCommand('underline', false, null); }); }
  }

  function startObserver() {
    if (S.observer || typeof MutationObserver !== 'function') return;
    S.observer = new MutationObserver(function () {
      clearTimeout(S.markTimer);
      S.markTimer = setTimeout(function () {
        if (!S.active) return;
        markWithin(document.body);
        markImages(document.body);
      }, 400);
    });
    S.observer.observe(document.body, { childList: true, subtree: true });
  }
  function stopObserver() {
    if (!S.observer) return;
    S.observer.disconnect();
    S.observer = null;
    clearTimeout(S.markTimer);
  }

  function bindEvents() {
    on(document, 'focusin', onFocus, true);
    on(document, 'input', onInput, true);
    on(document, 'mouseup', checkSelection, true);
    on(document, 'keyup', checkSelection, true);
    on(window, 'scroll', hideFmt, true);
    on(document, 'mousemove', onRemoveHover, true);
    on(document, 'mousedown', function (e) {
      if (!S.removing || S.uiHidden || isOurUI(e.target)) return;
      e.preventDefault();
    }, true);
    on(document, 'click', onRemoveClick, true);
    on(document, 'click', onClick, true);
    on(window, 'scroll', refreshRemoveHint, true);
    on(window, 'resize', refreshRemoveHint, true);

    var hist = S.els.hist;
    on(hist, 'click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-act]') : null;
      if (!b) return;
      var act = b.getAttribute('data-act');
      if (act === 'undo') undo();
      else if (act === 'redo') redo();
      else if (act === 'remove') setRemoving(!S.removing);
      else if (act === 'save') openSnapPanel();
      else if (act === 'done') setActive(false);
    });

    var fmt = S.els.fmt;
    on(fmt, 'mousedown', function (e) {
      if (e.target.tagName !== 'INPUT') saveRange();
    });
    on(fmt, 'click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-fmt]') : null;
      if (!b) return;
      var f = b.getAttribute('data-fmt');
      restoreRange();
      if (f === 'small') changeSize(-2);
      else if (f === 'large') changeSize(2);
      else if (f === 'bold') applyFormat(function () { document.execCommand('bold', false, null); });
      else if (f === 'italic') applyFormat(function () { document.execCommand('italic', false, null); });
      else if (f === 'underline') applyFormat(function () { document.execCommand('underline', false, null); });
      else if (f === 'strike') applyFormat(function () { document.execCommand('strikeThrough', false, null); });
      else if (f === 'clear') clearColors();
      else if (f === 'restore') restoreOriginal();
    });
    on(fmt, 'change', function (e) {
      var input = e.target;
      if (!input.getAttribute || !input.getAttribute('data-color')) return;
      var v = input.value;
      restoreRange();
      applyFormat(function () {
        document.execCommand('styleWithCSS', false, true);
        document.execCommand(input.getAttribute('data-color') === 'fg' ? 'foreColor' : 'hiliteColor', false, v);
      });
    });

    var drag = hist.querySelector('.ep-drag'), dragging = false, ox = 0, oy = 0;
    on(drag, 'mousedown', function (e) {
      dragging = true;
      var r = hist.getBoundingClientRect();
      ox = e.clientX - r.left;
      oy = e.clientY - r.top;
      hist.style.left = r.left + 'px';
      hist.style.top = r.top + 'px';
      hist.style.bottom = 'auto';
      hist.style.transform = 'none';
      e.preventDefault();
    });
    on(document, 'mousemove', function (e) {
      if (!dragging) return;
      var left = Math.min(Math.max(0, e.clientX - ox), Math.max(0, window.innerWidth - hist.offsetWidth));
      var top = Math.min(Math.max(0, e.clientY - oy), Math.max(0, window.innerHeight - hist.offsetHeight));
      hist.style.left = left + 'px';
      hist.style.top = top + 'px';
    });
    on(document, 'mouseup', function () { dragging = false; });
  }

  function setActive(value) {
    if (value && !S.built) {
      buildToolbars();
      bindEvents();
      markWithin(document.body);
      S.built = true;
    }
    if (S.batch) commitBatch();
    S.active = !!value;
    if (S.active && S.uiHidden) {
      clearTimeout(S.unhideTimer);
      S.uiHidden = false;
      document.body.classList.remove('ep-ui-hidden');
    }
    if (S.active) {
      markWithin(document.body);
      markImages(document.body);
    }
    document.body.classList.toggle('ep-editing', S.active);

    var marked = document.querySelectorAll('[data-ep-id]');
    for (var i = 0; i < marked.length; i++) {
      if (S.active) {
        marked[i].setAttribute('contenteditable', 'true');
        marked[i].setAttribute('spellcheck', 'false');
      } else {
        marked[i].removeAttribute('contenteditable');
      }
    }

    if (S.els.hist) S.els.hist.style.display = S.active ? 'flex' : 'none';
    if (!S.active) hideFmt();
    if (!S.active && S.removing) setRemoving(false);
    updateLauncher();
    if (S.active) {
      startObserver();
      if (S.els.hist) updateHist();
      toast('编辑已开启：点击任意文字即可修改，改完可点「💾 保存」留到下次');
    } else {
      stopObserver();
      closeSettings();
      closeImagePicker();
      closeSnapPanel();
      if (S.autoHideSeconds > 0) {
        setUiHidden(true, S.autoHideSeconds * 1000);
      } else {
        toast('编辑已保留：刷新页面即可恢复原状');
      }
    }
  }

  function toggle() {
    setActive(!S.active);
  }

  function destroy() {
    if (S.batchTimer) clearTimeout(S.batchTimer);
    if (S.markTimer) clearTimeout(S.markTimer);
    if (S.unhideTimer) clearTimeout(S.unhideTimer);
    stopObserver();
    for (var i = 0; i < S.handlers.length; i++) {
      var h = S.handlers[i];
      h[0].removeEventListener(h[1], h[2], h[3]);
    }
    S.handlers = [];
    var marked = document.querySelectorAll('[data-ep-id]');
    for (var j = 0; j < marked.length; j++) {
      marked[j].removeAttribute('contenteditable');
      marked[j].removeAttribute('data-ep-id');
    }
    document.body.classList.remove('ep-editing');
    document.body.classList.remove('ep-ui-hidden');
    var ids = ['ep-launcher', 'ep-history', 'ep-format', 'ep-toast', 'ep-settings', 'ep-image',
      'ep-remove-hint', 'ep-remove-bar', 'ep-shot-menu', 'ep-shot-layer', 'ep-snap', 'ep-snap-prompt',
      'ep-us-style'];
    for (var k = 0; k < ids.length; k++) {
      var n = document.getElementById(ids[k]);
      if (n && n.parentNode) n.parentNode.removeChild(n);
    }
    if (S.shotUrl) { try { URL.revokeObjectURL(S.shotUrl); } catch (e) {} }
    S.shotUrl = null;
    S.shotBlob = null;
    window.__epUserScriptLoaded = false;
  }

  function keepAlive() {
    if (typeof MutationObserver !== 'function' || !document.body) return;
    var guard = new MutationObserver(function () {
      var l = S.els.launcher;
      if (l && !document.body.contains(l)) document.body.appendChild(l);
      if (S.els.settings && !document.body.contains(S.els.settings)) document.body.appendChild(S.els.settings);
      if (S.els.image && !document.body.contains(S.els.image)) document.body.appendChild(S.els.image);
      if (S.els.shotMenu && !document.body.contains(S.els.shotMenu)) document.body.appendChild(S.els.shotMenu);
      if (S.els.shotLayer && !document.body.contains(S.els.shotLayer)) document.body.appendChild(S.els.shotLayer);
      if (S.els.removeHint && !document.body.contains(S.els.removeHint)) document.body.appendChild(S.els.removeHint);
      if (S.els.removeBar && !document.body.contains(S.els.removeBar)) document.body.appendChild(S.els.removeBar);
      if (S.els.snap && !document.body.contains(S.els.snap)) document.body.appendChild(S.els.snap);
      if (S.els.snapPrompt && !document.body.contains(S.els.snapPrompt)) document.body.appendChild(S.els.snapPrompt);
      if (S.built) {
        if (S.els.hist && !document.body.contains(S.els.hist)) document.body.appendChild(S.els.hist);
        if (S.els.fmt && !document.body.contains(S.els.fmt)) document.body.appendChild(S.els.fmt);
        if (S.els.toast && !document.body.contains(S.els.toast)) document.body.appendChild(S.els.toast);
      }
    });
    guard.observe(document.body, { childList: true });
  }

  function init() {
    if (!document.body) {
      setTimeout(init, 200);
      return;
    }
    var savedAuto = parseInt(load(AUTO_HIDE_KEY, AUTO_HIDE_DEFAULT), 10);
    S.autoHideSeconds = isNaN(savedAuto) ? AUTO_HIDE_DEFAULT : Math.max(0, Math.min(300, savedAuto));
    S.snapAuto = !!load(SNAP_AUTO_KEY, false);
    S.snapIgnore = snapIgnoreList();
    try { normalizeSnapIndex(); } catch (e) {}
    buildLauncher();
    applyLauncherPref();
    on(document, 'keydown', onKeyDown, true);
    on(document, 'mousedown', function (e) {
      var p = S.els.settings;
      if (!p || !p.classList.contains('show')) return;
      if (p.contains(e.target) || (S.els.launcher && S.els.launcher.contains(e.target))) return;
      closeSettings();
    }, true);
    on(document, 'mousedown', function (e) {
      var p = S.els.image;
      if (!p || !p.classList.contains('show')) return;
      if (p.contains(e.target)) return;
      if (S.imgTarget && S.imgTarget.contains(e.target)) return;
      closeImagePicker();
    }, true);
    on(document, 'mousedown', function (e) {
      var m = S.els.shotMenu;
      if (!m || !m.classList.contains('show')) return;
      if (m.contains(e.target)) return;
      if (S.els.launcher && S.els.launcher.contains(e.target)) return;
      closeShotMenu();
    }, true);
    on(document, 'mousedown', function (e) {
      var p = S.els.snap;
      if (!p || !p.classList.contains('show')) return;
      if (p.contains(e.target)) return;
      if (S.els.launcher && S.els.launcher.contains(e.target)) return;
      closeSnapPanel();
    }, true);
    keepAlive();

    var savedHere = savedSnapshot();
    if (savedHere && savedHere.count) {
      if (S.snapAuto) {
        setTimeout(function () {
          if (S.uiHidden || S.active) return;
          importSnapshot(savedHere);
        }, 700);
      } else {
        setTimeout(function () { showSnapPrompt(savedHere); }, 900);
      }
    }

    if (typeof GM_registerMenuCommand === 'function') {
      try {
        GM_registerMenuCommand('开启 / 关闭编辑文字（Alt+Shift+E）', toggle);
        GM_registerMenuCommand('移除元素：点选清理干扰内容（Alt+Shift+R）', function () {
          if (!S.active) setActive(true);
          setRemoving(!S.removing);
        });
        GM_registerMenuCommand('截图：当前视窗（Alt+Shift+S）', function () { runShot(false); });
        GM_registerMenuCommand('截图：整张网页', function () { runShot(true); });
        GM_registerMenuCommand('设置完成后自动隐藏秒数…', openSettings);
        GM_registerMenuCommand('截图：隐藏 / 显示全部悬浮界面（Alt+Shift+H）', function () { setUiHidden(!S.uiHidden); });
        GM_registerMenuCommand('截图：隐藏界面 5 秒后自动恢复', function () { setUiHidden(true, 5000); });
        GM_registerMenuCommand('隐藏右下角悬浮按钮', function () { setLauncherHidden(true); });
        GM_registerMenuCommand('显示右下角悬浮按钮', function () { setLauncherHidden(false); });
        GM_registerMenuCommand('撤销上一次修改', function () { if (S.built) undo(); });
        GM_registerMenuCommand('保存本页修改（快照）…（Alt+Shift+P）', openSnapPanel);
        GM_registerMenuCommand('导入本页已保存的修改', importSaved);
        GM_registerMenuCommand('快照匹配：设置要忽略的 URL 参数…', editSnapIgnore);
        GM_registerMenuCommand('删除本页保存的修改', deleteSaved);
        GM_registerMenuCommand('打开页面时自动导入：开 / 关', function () {
          S.snapAuto = !S.snapAuto;
          store(SNAP_AUTO_KEY, S.snapAuto);
          toast(S.snapAuto ? '已开启：打开页面会自动导入保存的修改' : '已关闭自动导入');
        });
        GM_registerMenuCommand('退出并清理编辑状态', destroy);
      } catch (e) {}
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
