/* PATCH web bridge
   Makes the app's own pages (home, store, calculator, admin) work in a normal
   browser. The Android build talks to a native layer (window.PatchNative);
   here the same calls go straight to Firestore and Firebase Auth over REST. */
(function () {
  'use strict';

  var PROJECT = 'patch-technology';
  var DB = 'default';
  var KEY = 'AIzaSyDMa3WcGM3YfU1taF5M9eaZ63Cb87U_EYA';
  var CACHE = 'patch_products_v1';
  var AUTH = 'patch_auth_v1';
  var DOCS = 'https://firestore.googleapis.com/v1/projects/' + PROJECT +
             '/databases/' + DB + '/documents';
  var IDP = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + KEY;
  var TOKEN = 'https://securetoken.googleapis.com/v1/token?key=' + KEY;

  var session = null;
  try { session = JSON.parse(localStorage.getItem(AUTH) || 'null'); } catch (e) { session = null; }

  function cloud(name) {
    var c = window.PatchCloud;
    if (!c || typeof c[name] !== 'function') { return; }
    var args = Array.prototype.slice.call(arguments, 1);
    try { c[name].apply(c, args); } catch (e) {}
  }

  function cacheGet() {
    try { return JSON.parse(localStorage.getItem(CACHE) || '[]'); } catch (e) { return []; }
  }
  function cacheSet(list) {
    try { localStorage.setItem(CACHE, JSON.stringify(list)); } catch (e) {}
  }

  function str(v) {
    if (!v) { return ''; }
    if (v.stringValue != null) { return v.stringValue; }
    if (v.integerValue != null) { return String(v.integerValue); }
    if (v.doubleValue != null) { return String(v.doubleValue); }
    if (v.booleanValue != null) { return String(v.booleanValue); }
    return '';
  }
  function num(v) {
    if (!v) { return 0; }
    if (v.integerValue != null) { return Number(v.integerValue); }
    if (v.doubleValue != null) { return Number(v.doubleValue); }
    if (v.stringValue != null) { return Number(v.stringValue) || 0; }
    return 0;
  }
  function decode(doc) {
    var f = doc.fields || {};
    return {
      id: String(doc.name || '').split('/').pop(),
      name: str(f.name),
      price: str(f.price),
      desc: str(f.desc),
      img: str(f.img),
      shelf: str(f.shelf),
      order: num(f.order)
    };
  }
  function fieldsFor(p, order) {
    var f = {
      name: { stringValue: p.name || '' },
      price: { stringValue: String(p.price || '') },
      desc: { stringValue: p.desc || '' },
      img: { stringValue: p.img || '' },
      shelf: { stringValue: p.shelf || '' }
    };
    if (order != null) { f.order = { integerValue: String(order) }; }
    return f;
  }

  function saveSession(s) {
    session = s;
    try {
      if (s) { localStorage.setItem(AUTH, JSON.stringify(s)); }
      else { localStorage.removeItem(AUTH); }
    } catch (e) {}
  }

  function authHeader() {
    return session && session.idToken ? { 'Authorization': 'Bearer ' + session.idToken } : {};
  }

  function refresh() {
    if (!session || !session.refreshToken) { return Promise.reject(new Error('no-session')); }
    return fetch(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(session.refreshToken)
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.id_token) { throw new Error('refresh-failed'); }
      saveSession({
        idToken: j.id_token,
        refreshToken: j.refresh_token || session.refreshToken,
        email: session.email,
        at: Date.now()
      });
      return session.idToken;
    });
  }

  function ensureToken() {
    if (!session) { return Promise.reject(new Error('no-session')); }
    if (Date.now() - (session.at || 0) < 45 * 60 * 1000) { return Promise.resolve(session.idToken); }
    return refresh().catch(function () { return session.idToken; });
  }

  function api(url, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, authHeader(), opts.headers || {});
    return ensureToken().then(function () {
      opts.headers = Object.assign({ 'Content-Type': 'application/json' }, authHeader(), opts.headers || {});
      return fetch(url, opts);
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (j.error) {
          if (j.error.code === 401 || j.error.status === 'UNAUTHENTICATED') {
            return refresh().then(function () {
              opts.headers = Object.assign({ 'Content-Type': 'application/json' }, authHeader(), opts.headers || {});
              return fetch(url, opts);
            }).then(function (r2) { return r2.json(); }).then(function (j2) {
              if (j2.error) { throw new Error(j2.error.message || 'cloud'); }
              return j2;
            });
          }
          throw new Error(j2msg(j));
        }
        return j;
      });
    });
  }
  function j2msg(j) {
    var m = (j.error && j.error.message) || 'cloud';
    if (/insufficient permissions|PERMISSION_DENIED/i.test(m)) { return 'مفيش صلاحية للقراءة أو الحفظ في قاعدة البيانات'; }
    if (/NOT_FOUND/i.test(m)) { return 'قاعدة البيانات مش موجودة'; }
    if (/quota|RESOURCE_EXHAUSTED/i.test(m)) { return 'الحد المسموح خلص، جرب بعد شوية'; }
    return m;
  }

  function load() {
    /* runQuery, not the collection listing: the rules allow the query but refuse the list endpoint */
    var url = DOCS + ':runQuery?key=' + encodeURIComponent(KEY);
    var body = JSON.stringify({ structuredQuery: { from: [{ collectionId: 'products' }], limit: 300 } });
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body })
      .then(function (r) { return r.json(); }).then(function (j) {
        var err = (j && j.error) || (Array.isArray(j) && j[0] && j[0].error);
        if (err) { throw new Error(j2msg({ error: err })); }
        var list = (j || []).filter(function (row) { return row && row.document; })
                            .map(function (row) { return decode(row.document); });
        list.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
        cacheSet(list);
        cloud('update', list);
        return list;
      });
  }

  var native = {
    /* synchronous read of what we already know, same as the Android cache */
    products: function () { return JSON.stringify(cacheGet()); },

    signIn: function (email, pass) {
      fetch(IDP, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, password: pass, returnSecureToken: true })
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (j.error) {
          var c = j.error.message || '';
          var msg = 'الإيميل أو الباسورد غلط';
          if (/TOO_MANY_ATTEMPTS/.test(c)) { msg = 'محاولات كتير، جرب بعد شوية'; }
          else if (/OPERATION_NOT_ALLOWED/.test(c)) { msg = 'الدخول بالإيميل مش مفعّل في المشروع'; }
          else if (/API key not valid|API_KEY/.test(c)) { msg = 'مفتاح المشروع مش مقبول من المتصفح'; }
          else if (/NETWORK|Failed to fetch/.test(c)) { msg = 'مفيش نت، جرب تاني'; }
          cloud('authError', msg);
          return;
        }
        saveSession({
          idToken: j.idToken,
          refreshToken: j.refreshToken,
          email: j.email || email,
          at: Date.now()
        });
        cloud('auth', true, j.email || email);
        load().catch(function (e) { cloud('cloudError', e.message); });
      }).catch(function () { cloud('authError', 'مفيش نت، جرب تاني'); });
      return true;
    },

    signOut: function () {
      saveSession(null);
      cloud('auth', false);
      return true;
    },

    saveProduct: function (token, payloadJson) {
      var p;
      try { p = JSON.parse(payloadJson); } catch (e) { cloud('saveResult', token, false, null, 'البيانات مش مظبوطة'); return false; }
      var list = cacheGet();
      var order = p.isNew ? list.length : null;
      if (!p.isNew) {
        var found = null;
        for (var i = 0; i < list.length; i++) { if (list[i].id === p.id) { found = list[i]; } }
        if (found && found.order != null) { order = found.order; }
      }
      var body = { fields: fieldsFor(p, order) };
      var url, method;
      if (p.isNew) {
        url = DOCS + '/products?key=' + encodeURIComponent(KEY);
        method = 'POST';
      } else {
        var mask = 'updateMask.fieldPaths=name&updateMask.fieldPaths=price&updateMask.fieldPaths=desc' +
                   '&updateMask.fieldPaths=img&updateMask.fieldPaths=shelf';
        if (order != null) { mask += '&updateMask.fieldPaths=order'; }
        url = DOCS + '/products/' + encodeURIComponent(p.id) + '?key=' + encodeURIComponent(KEY) + '&' + mask;
        method = 'PATCH';
      }
      api(url, { method: method, body: JSON.stringify(body) }).then(function (doc) {
        var id = String(doc.name || '').split('/').pop() || p.id;
        cloud('saveResult', token, true, id, '');
      }).catch(function (e) {
        cloud('saveResult', token, false, null, e.message || 'الحفظ مش وصل للسحابة');
      });
      return true;
    },

    deleteProduct: function (id) {
      var url = DOCS + '/products/' + encodeURIComponent(id) + '?key=' + encodeURIComponent(KEY);
      api(url, { method: 'DELETE' }).then(function () {
        load().catch(function () {});
      }).catch(function (e) {
        cloud('cloudError', e.message || 'الحذف مش وصل للسحابة');
        load().catch(function () {});
      });
      return true;
    },

    reorder: function (csv) {
      var ids = String(csv || '').split(',').filter(function (x) { return x; });
      var chain = Promise.resolve();
      ids.forEach(function (id, i) {
        chain = chain.then(function () {
          var url = DOCS + '/products/' + encodeURIComponent(id) + '?key=' + encodeURIComponent(KEY) +
                    '&updateMask.fieldPaths=order';
          return api(url, { method: 'PATCH', body: JSON.stringify({ fields: { order: { integerValue: String(i) } } }) });
        });
      });
      chain.catch(function (e) { cloud('cloudError', e.message || 'الترتيب مش وصل للسحابة'); });
      return true;
    }
  };

  window.PatchNative = native;
  if (!window.PatchApp) {
    window.PatchApp = { version: function () { return '1.1.5 · ويب'; } };
  }

  /* pull the cloud list once the page has its PatchCloud hooks in place */
  function boot() {
    if (session && session.email) { cloud('auth', true, session.email); }
    load().catch(function () {
      /* offline or blocked: the page keeps showing what is already on the device */
    });
  }
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(boot, 0);
  } else {
    window.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 0); });
  }
})();
