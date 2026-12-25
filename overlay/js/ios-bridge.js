/* Zad iOS bridge: implements the Android ZadNative / ZadTasmee JS interfaces
   on top of Capacitor plugins + web APIs, so www/js/app.js runs unchanged.
   Loaded after prayer.js, before app.js.
   Audited against Android MainActivity.Bridge (29 methods) +
   ZadTasmeeBridge (3 methods) on 2026-12-25. */
(function(){
'use strict';
var Cap = window.Capacitor || null;
var P = (Cap && Cap.Plugins) || {};
function plugin(name){ return P[name] || null; }
function call(name, method, args){
  var pl = plugin(name);
  if(!pl || !pl[method]) return Promise.reject(new Error(name+' unavailable'));
  return pl[method](args || {});
}
function fire(fn){ try{ if(window[fn]) window[fn].apply(null, [].slice.call(arguments,1)); }catch(e){} }
/* Cold-start delivery: Android retries deep-link / notification routes
   until the page defines its handler; do the same here. */
function fireWhenReady(fn){
  var args = [].slice.call(arguments,1), tries = 0;
  (function attempt(){
    if(window[fn]){ try{ window[fn].apply(null,args); }catch(e){} return; }
    if(tries++ < 24) setTimeout(attempt, 500);
  })();
}


/* ---------- Launch animation (Android SplashView parity, 3s) ----------
   Letter fades in on black, yellow dot drops bouncing, then the
   backdrop fades revealing Home. Tap to skip; hard removal at 3s
   so it can never block the app. */
(function(){
  try{
    var style = document.createElement('style');
    style.textContent =
      '#zad-splash{position:fixed;inset:0;background:#000;z-index:99999;' +
      'display:flex;align-items:center;justify-content:center;' +
      'transition:opacity .7s ease}' +
      '#zad-splash .box{position:relative;width:min(62vw,320px);aspect-ratio:1}' +
      '#zad-splash img{position:absolute;inset:0;width:100%;height:100%}' +
      '#zad-splash .letter{animation:zadFade 1s ease both}' +
      '#zad-splash .dot{animation:zadDrop 1.1s cubic-bezier(.28,.84,.42,1) .55s both;' +
      'filter:sepia(1) saturate(6) hue-rotate(2deg) brightness(1.15)}' +
      '@keyframes zadFade{from{opacity:0;transform:scale(.94)}to{opacity:1;transform:scale(1)}}' +
      '@keyframes zadDrop{0%{opacity:0;transform:translateY(-46%)}55%{opacity:1;transform:translateY(0)}' +
      '72%{transform:translateY(-7%)}88%{transform:translateY(0)}94%{transform:translateY(-2.5%)}100%{opacity:1;transform:translateY(0)}}';
    document.head.appendChild(style);
    var el = document.createElement('div');
    el.id = 'zad-splash';
    el.innerHTML = '<div class="box"><img class="letter" src="splash_letter.png" alt="">' +
                   '<img class="dot" src="splash_dot.png" alt=""></div>';
    var done = false;
    var remove = function(){
      if(done) return; done = true;
      el.style.opacity = '0';
      setTimeout(function(){ if(el.parentNode) el.parentNode.removeChild(el); }, 750);
    };
    el.addEventListener('click', remove);
    var mount = function(){ document.body.appendChild(el); setTimeout(remove, 2300); };
    if(document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount);
    setTimeout(remove, 3000);
  }catch(e){}
})();

/* ---------- Audio queue (listening / mushaf playback) ---------- */
var audio = null, queue = null, qIndex = 0, ayahLeft = 1, rangeLeft = 1, pauseTimer = null;
function playbackState(event){
  var it = queue && queue.items[qIndex];
  var st = {active:!!queue, playing:!!(audio && !audio.paused && queue),
    surah: it?it.surah:0, ayah: it?it.ayah:0, index:qIndex,
    total: queue?queue.items.length:0, title: queue?(queue.title||'زاد Zad'):'',
    label: it?(it.label||''):'',
    repeatAyah: queue?(queue.repeatAyah||1):1,
    repeatRange: queue?(queue.repeatRange||1):1,
    ayahLeft: ayahLeft, rangeLeft: rangeLeft};
  if(event) st.event = event;
  return JSON.stringify(st);
}
function emitState(event){
  fire('onPlaybackState', playbackState(event));
  if('mediaSession' in navigator){
    try{ navigator.mediaSession.playbackState =
      (queue && audio && !audio.paused) ? 'playing' : (queue ? 'paused' : 'none'); }catch(e){}
  }
}
function playCurrent(){
  if(!queue) return;
  var it = queue.items[qIndex];
  if(!it){ stopPlayback(); return; }
  if(!audio) audio = new Audio();
  if(pauseTimer){ clearTimeout(pauseTimer); pauseTimer = null; }
  audio.src = it.url;
  audio.onended = function(){
    var advance = function(){
      if(!queue) return;
      if(ayahLeft > 1){ ayahLeft--; return playCurrent(); }
      if(qIndex < queue.items.length - 1){ qIndex++; ayahLeft = queue.repeatAyah||1; return playCurrent(); }
      if(rangeLeft > 1){ rangeLeft--; qIndex = 0; ayahLeft = queue.repeatAyah||1; return playCurrent(); }
      stopPlayback(); emitState('finished');
    };
    var s = queue && queue.pauseSec ? queue.pauseSec*1000 : 0;
    if(s) pauseTimer = setTimeout(advance, s); else advance();
  };
  audio.onerror = function(){
    emitState('error');
    /* Skip a broken ayah file, unless it is the only/last item (Android parity). */
    if(queue && queue.items.length > 1 && qIndex < queue.items.length - 1){
      qIndex++; ayahLeft = queue.repeatAyah||1; playCurrent();
    } else stopPlayback();
  };
  if('mediaSession' in navigator){
    try{ navigator.mediaSession.metadata = new MediaMetadata({
        title: it.label||(it.surah+':'+it.ayah), artist: queue.title||'زاد Zad', album:'زاد Zad'});
      navigator.mediaSession.setActionHandler('play', resumePlayback);
      navigator.mediaSession.setActionHandler('pause', pausePlayback);
      navigator.mediaSession.setActionHandler('nexttrack', nextPlayback);
      navigator.mediaSession.setActionHandler('previoustrack', prevPlayback);
      navigator.mediaSession.setActionHandler('stop', stopPlayback);
    }catch(e){}
  }
  emitState(); /* optimistic: UI shows pause while buffering, like Android */
  var pr = audio.play(); if(pr && pr.then) pr.then(function(){ emitState(); }).catch(function(){ emitState(); });
}
function playQueue(json){
  try{ queue = JSON.parse(json); }catch(e){ return; }
  if(!queue.items || !queue.items.length){ queue = null; emitState(); return; }
  qIndex = Math.min(Math.max(0, queue.index||0), queue.items.length-1);
  ayahLeft = queue.repeatAyah || 1; rangeLeft = queue.repeatRange || 1;
  playCurrent();
}
function pausePlayback(){
  if(pauseTimer){ clearTimeout(pauseTimer); pauseTimer = null; }
  if(audio) audio.pause();
  emitState();
}
function resumePlayback(){ if(queue && audio){ var pr = audio.play(); if(pr && pr.catch) pr.catch(function(){}); } emitState(); }
function nextPlayback(){ if(queue && qIndex < queue.items.length-1){ qIndex++; ayahLeft = queue.repeatAyah||1; playCurrent(); } }
function prevPlayback(){ if(queue && qIndex > 0){ qIndex--; ayahLeft = queue.repeatAyah||1; playCurrent(); } }
function stopPlayback(){
  queue = null;
  if(pauseTimer){ clearTimeout(pauseTimer); pauseTimer = null; }
  if(audio){ audio.pause(); audio.removeAttribute('src'); }
  emitState();
}

/* ---------- Local notifications (adhan / adhkar / wird / hadith) ---------- */
var notifGranted = false;
function refreshNotifStatus(){
  return call('LocalNotifications','checkPermissions').then(function(r){
    notifGranted = r && r.display === 'granted'; return notifGranted;
  }).catch(function(){ return false; });
}
refreshNotifStatus();
function atTime(dayOffset, hhmm){
  var p = String(hhmm||'07:00').split(':');
  var d = new Date(); d.setDate(d.getDate()+dayOffset);
  d.setHours(parseInt(p[0],10)||0, parseInt(p[1],10)||0, 0, 0);
  return d;
}
function fmtHrs(h){
  var hh = Math.floor(h) % 24, mm = Math.round((h%1)*60);
  if(mm === 60){ mm = 0; hh = (hh+1)%24; }
  return (hh<10?'0':'')+hh+':'+(mm<10?'0':'')+mm;
}
function scheduleReminders(json){
  var cfg; try{ cfg = JSON.parse(json); }catch(e){ return; }
  try{ localStorage.setItem('zad-reminders-config', json); }catch(e){}
  var LN = plugin('LocalNotifications'); if(!LN) return;
  LN.getPending().then(function(pend){
    /* Keep the 1-minute test notification (id 1999), like Android. */
    var ids = (pend.notifications||[])
      .filter(function(n){ return n.id !== 1999; })
      .map(function(n){ return {id:n.id}; });
    return ids.length ? LN.cancel({notifications:ids}) : null;
  }).then(function(){
    var list = [], id = 1000, now = Date.now();
    function add(title, body, date, route){
      if(date.getTime() <= now + 5000) return;
      list.push({id:id++, title:title||'زاد Zad', body:body||'', sound:'default',
        schedule:{at:date}, extra:{route:route||'home'}});
    }
    var day, d;
    if(cfg.adhkar && cfg.adhkar.enabled){
      for(day=0; day<14; day++){
        add(cfg.adhkar.morningTitle, cfg.adhkar.morningBody, atTime(day, cfg.adhkar.morning), 'adhkar_morning');
        add(cfg.adhkar.eveningTitle, cfg.adhkar.eveningBody, atTime(day, cfg.adhkar.evening), 'adhkar_evening');
      }
    }
    if(cfg.wird && cfg.wird.enabled){
      for(day=0; day<14; day++) add(cfg.wird.title, cfg.wird.body, atTime(day, cfg.wird.time), 'wird');
    }
    if(cfg.hadith && cfg.hadith.enabled && cfg.hadith.items && cfg.hadith.items.length){
      /* Android parity: one rolling alarm; opening the app must not
         postpone it, and the item index advances per fire, not per
         reschedule. Persist next-fire + index and derive the window. */
      var step = Math.max(1, cfg.hadith.intervalHours||6) * 3600e3;
      var nextAt = parseInt(localStorage.getItem('zad-hadith-next-at')||'0',10) || 0;
      var idx = parseInt(localStorage.getItem('zad-hadith-idx')||'0',10) || 0;
      if(nextAt <= now || nextAt > now + step + 3600e3){
        if(nextAt > 0 && nextAt <= now){
          var missed = Math.floor((now - nextAt)/step) + 1;
          idx += missed; nextAt += missed*step;
        } else nextAt = now + step;
        localStorage.setItem('zad-hadith-next-at', String(nextAt));
        localStorage.setItem('zad-hadith-idx', String(idx));
      }
      for(var i=0;i<12;i++){
        var item = cfg.hadith.items[(idx+i) % cfg.hadith.items.length];
        add(item.title, item.body, new Date(nextAt + step*i), item.route||'hadith');
      }
    }
    if(cfg.prayer && cfg.prayer.enabled && cfg.prayer.lat != null &&
       typeof computePrayerTimes === 'function'){
      var keys = ['fajr','dhuhr','asr','maghrib','isha'];
      for(day=0; day<7; day++){
        d = new Date(); d.setDate(d.getDate()+day);
        var tz = -d.getTimezoneOffset()/60;
        var times = computePrayerTimes(d, cfg.prayer.lat, cfg.prayer.lng, tz,
                                       cfg.prayer.method, cfg.prayer.asr);
        keys.forEach(function(k, ki){
          var h = times[k]; if(h == null || isNaN(h)) return;
          var when = new Date(d);
          when.setHours(Math.floor(h), Math.round((h%1)*60), 0, 0);
          var name = (cfg.prayer.names && cfg.prayer.names[ki]) || k;
          /* Android body: "<bodyTemplate> <name> · HH:MM" */
          var body = String(cfg.prayer.bodyTemplate||'') + ' ' + name + ' · ' + fmtHrs(h);
          add('🕌 ' + name, body, when, 'prayer');
        });
      }
    }
    /* iOS caps pending local notifications at 64 — keep the soonest 60.
       The window rolls forward on every app resume (see below), so
       coverage is ~7-14 days depending on enabled reminder types;
       Android rolls on each fire/boot instead. */
    list.sort(function(a,b){ return a.schedule.at - b.schedule.at; });
    list = list.slice(0, 60);
    if(list.length) return LN.schedule({notifications:list});
  }).catch(function(){});
}
function testNotification(title, body, delayMs){
  var LN = plugin('LocalNotifications'); if(!LN) return;
  LN.schedule({notifications:[{id:1999, title:title||'زاد Zad', body:body||'',
    sound:'default',
    schedule:{at:new Date(Date.now()+(delayMs||1500))},
    extra:{route:'settings'}}]}).catch(function(){});
}

/* ---------- Compass ---------- */
var compassHandler = null;
function startCompass(){
  if(compassHandler) return;
  var attach = function(){
    if(compassHandler) return;
    compassHandler = function(e){
      var az = null;
      if(typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0)
        az = e.webkitCompassHeading;
      else if(e.alpha != null) az = 360 - e.alpha;
      if(az != null) fire('onCompass', az);
    };
    window.addEventListener('deviceorientation', compassHandler, true);
  };
  if(window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission){
    DeviceOrientationEvent.requestPermission().then(function(r){ if(r==='granted') attach(); }).catch(function(){});
  } else attach();
}
function stopCompass(){ if(compassHandler) window.removeEventListener('deviceorientation', compassHandler, true); compassHandler = null; }

/* ---------- Machine translation (same free providers as Android) ---------- */
function translate(id, text, source, target){
  var done = function(out){ fire('onZadTranslate', id, out || null); };
  if(!text || !String(text).trim()) return done(null);
  text = String(text);
  function timed(url, opts){
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctl ? setTimeout(function(){ ctl.abort(); }, 9000) : null;
    var o = opts || {}; if(ctl) o.signal = ctl.signal;
    return fetch(url, o).then(function(r){
      if(timer) clearTimeout(timer);
      if(!r.ok) throw new Error('http '+r.status);
      return r.json();
    });
  }
  function google(client, path){
    return function(){
      return timed('https://translate.googleapis.com/translate_a/'+path+
        '?client='+client+'&sl='+source+'&tl='+target+'&dt=t',
        {method:'POST',
         headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
         body:'q='+encodeURIComponent(text)}).then(function(j){
        if(Array.isArray(j) && Array.isArray(j[0]))
          return j[0].map(function(s){ return (s && s[0]) || ''; }).join('');
        return null;
      });
    };
  }
  var attempts = [google('gtx','single'), google('at','t')];
  if(new Blob([text]).size <= 480){
    attempts.push(function(){
      return timed('https://api.mymemory.translated.net/get?q='+
        encodeURIComponent(text)+'&langpair='+source+'|'+target).then(function(j){
        var out = j && j.responseData && j.responseData.translatedText;
        return (out && !/MYMEMORY WARNING|INVALID/.test(out)) ? out : null;
      });
    });
  }
  ['lingva.thedaviddelta.com','translate.plausibility.cloud'].forEach(function(host){
    attempts.push(function(){
      return timed('https://'+host+'/api/v1/'+source+'/'+target+'/'+
        encodeURIComponent(text)).then(function(j){ return (j && j.translation) || null; });
    });
  });
  (function attempt(i){
    if(i >= attempts.length) return done(null);
    attempts[i]().then(function(out){
      if(out && out.trim() && out.trim() !== text.trim()) done(out); else attempt(i+1);
    }).catch(function(){ attempt(i+1); });
  })(0);
}

/* ---------- Native helpers via ZadTasmee plugin (compiled in app target) ---------- */
function nativePlugin(method, args){
  var pl = plugin('ZadTasmee');
  if(pl && pl[method]) return pl[method](args || {});
  return Promise.reject(new Error('ZadTasmee unavailable'));
}
function openAppSettings(){
  nativePlugin('openAppSettings').catch(function(){});
}

/* ---------- ZadNative ---------- */
window.ZadNative = {
  speechDiagnostics: function(){
    return 'engine=sherpa-quran-asr-tiny platform=ios plugin=' +
      (plugin('ZadTasmee') ? 'present' : 'missing') + ' bridge=capacitor';
  },
  openUrl: function(url){
    url = String(url || '');
    /* Google OAuth must use ASWebAuthenticationSession so the
       zad://auth callback is intercepted (SFSafariViewController /
       Capacitor Browser cannot reliably return custom schemes). */
    if(url.indexOf('/auth/google/start') !== -1){
      nativePlugin('openAuth', {url:url}).catch(function(){
        call('Browser','open',{url:url}).catch(function(){ window.open(url,'_blank'); });
      });
      return;
    }
    /* WhatsApp / tel / mailto must leave the app (Android parity). */
    if(url.indexOf('wa.me/') !== -1 || /^(whatsapp:|tel:|mailto:)/.test(url)){
      nativePlugin('openExternal', {url:url}).catch(function(){ window.open(url,'_blank'); });
      return;
    }
    call('Browser','open',{url:url}).catch(function(){ window.open(url,'_blank'); });
  },
  getLocation: function(){
    call('Geolocation','getCurrentPosition',{enableHighAccuracy:true, timeout:15000})
      .then(function(pos){ fire('onLocation', pos.coords.latitude, pos.coords.longitude); })
      .catch(function(){
        if(navigator.geolocation) navigator.geolocation.getCurrentPosition(
          function(p){ fire('onLocation', p.coords.latitude, p.coords.longitude); },
          function(){ fire('onLocationError'); }, {timeout:15000});
        else fire('onLocationError');
      });
  },
  startCompass: startCompass,
  stopCompass: stopCompass,
  vibrate: function(ms){
    call('Haptics','vibrate',{duration:ms||50}).catch(function(){
      if(navigator.vibrate) navigator.vibrate(ms||50); });
  },
  keepScreenOn: function(on){
    nativePlugin('keepScreenOn', {on:!!on}).catch(function(){});
  },
  copyText: function(text){
    call('Clipboard','write',{string:String(text||'')}).catch(function(){
      if(navigator.clipboard) navigator.clipboard.writeText(String(text||'')); });
  },
  saveFile: function(name, mime, base64){
    var safe = String(name || 'zad-file').replace(/[\\/:*?"<>|]/g, '_');
    if(!safe.trim()) safe = 'zad-file';
    call('Filesystem','writeFile',{path:safe, data:base64, directory:'DOCUMENTS'})
      .then(function(res){
        fire('onZadFileSaved', true, safe);
        /* Offer the real file URI via the share sheet (Save to Files). */
        var uri = res && res.uri;
        if(uri) return call('Share','share',{title:safe, url:uri}).catch(function(){});
      })
      .catch(function(){ fire('onZadFileSaved', false, ''); });
  },
  shareText: function(text){
    call('Share','share',{title:'زاد Zad', text:String(text||'')}).catch(function(){
      if(navigator.share) navigator.share({title:'زاد Zad', text:String(text||'')}); });
  },
  playQueue: playQueue,
  pausePlayback: pausePlayback,
  resumePlayback: resumePlayback,
  nextPlayback: nextPlayback,
  prevPlayback: prevPlayback,
  stopPlayback: stopPlayback,
  getPlaybackState: function(){ return playbackState(); },
  scheduleReminders: scheduleReminders,
  testNotification: function(t,b){ testNotification(t,b,1500); },
  testNotificationInMinute: function(t,b){ testNotification(t,b,60000); },
  translate: translate,
  setWidgetConfig: function(json){
    /* Stored in the App Group for the WidgetKit extension (not yet
       built — Android widgets have no iOS counterpart yet). */
    try{ localStorage.setItem('zad-widget-config', json); }catch(e){}
    nativePlugin('setWidgetConfig', {config:json}).catch(function(){});
  },
  requestPinWidget: function(){ return false; },     /* iOS: user adds widgets manually */
  requestPinWidget4x2: function(){ return false; },
  notificationStatus: function(){
    /* iOS has no exact-alarm permission or battery exemption:
       local notifications fire on time by system design. */
    return JSON.stringify({notif:notifGranted, exact:true, battery:true});
  },
  openNotificationSettings: openAppSettings,
  openBatterySettings: openAppSettings,
  openExactAlarmSettings: openAppSettings,
  requestNotifications: function(){
    call('LocalNotifications','requestPermissions').then(function(r){
      notifGranted = r && r.display === 'granted';
      /* rationale=false when denied: iOS will not prompt again,
         so the UI sends the user to Settings (Android parity). */
      fire('onNotifPermResult', notifGranted, notifGranted);
    }).catch(function(){ fire('onNotifPermResult', false, false); });
  }
};

/* ---------- ZadTasmee (offline recitation, native sherpa-onnx plugin) ---------- */
var tasmee = plugin('ZadTasmee');
if(tasmee){
  if(tasmee.addListener){
    tasmee.addListener('partial', function(e){ fire('onZadTasmeePartial', e.text||''); });
    tasmee.addListener('final', function(e){ fire('onZadTasmeeFinal', e.text||''); });
    tasmee.addListener('event', function(e){ fire('onZadTasmeeEvent', e.name||'', e.detail||''); });
    tasmee.addListener('error', function(e){ fire('onZadTasmeeError', e.code||'unavailable'); });
    tasmee.addListener('authCallback', function(e){
      if(e && e.url) fireWhenReady('onAuthDeepLink', e.url);
    });
  }
  window.ZadTasmee = {
    start: function(mode){ tasmee.start({mode:mode||'tasmee3'}).catch(function(e){
      fire('onZadTasmeeError', (e && e.message) || 'unavailable'); }); },
    stop: function(finalize){ tasmee.stop({finalize:!!finalize}).catch(function(){}); },
    diagnostics: function(){ return 'engine=sherpa-quran-asr-tiny platform=ios plugin=present'; }
  };
} else {
  /* Plugin not compiled in: report honestly instead of faking. */
  window.ZadTasmee = {
    start: function(){ setTimeout(function(){ fire('onZadTasmeeError','unavailable'); }, 50); },
    stop: function(){},
    diagnostics: function(){ return 'engine=sherpa-quran-asr-tiny platform=ios plugin=missing'; }
  };
}

/* ---------- App lifecycle: deep links, resume, notification taps ---------- */
var App = plugin('App');
if(App){
  if(App.addListener){
    App.addListener('appUrlOpen', function(e){
      if(e && e.url) fireWhenReady('onAuthDeepLink', e.url);
    });
    App.addListener('resume', function(){
      fire('onAppResume');
      refreshNotifStatus();
      /* Roll the 60-notification window forward (Android re-arms on
         resume/boot/fire; iOS pending notifications survive reboot,
         so resume + cold start below is the equivalent). */
      try{
        var cfg = localStorage.getItem('zad-reminders-config');
        if(cfg) scheduleReminders(cfg);
      }catch(e){}
    });
  }
  if(App.getLaunchUrl){
    App.getLaunchUrl().then(function(r){
      if(r && r.url && r.url.indexOf('zad://auth') === 0)
        fireWhenReady('onAuthDeepLink', r.url);
    }).catch(function(){});
  }
}
var LN = plugin('LocalNotifications');
if(LN && LN.addListener){
  LN.addListener('localNotificationActionPerformed', function(e){
    var route = e && e.notification && e.notification.extra && e.notification.extra.route;
    if(route) fireWhenReady('onZadOpenRoute', route);
  });
}
})();
