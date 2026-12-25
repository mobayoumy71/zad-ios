/* Zad iOS bridge: implements the Android ZadNative / ZadTasmee JS interfaces
   on top of Capacitor plugins + web APIs, so www/js/app.js runs unchanged.
   Loaded after prayer.js, before app.js. */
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

/* ---------- Audio queue (listening / mushaf playback) ---------- */
var audio = null, queue = null, qIndex = 0, ayahLeft = 1, rangeLeft = 1, pauseTimer = null;
function playbackState(){
  var it = queue && queue.items[qIndex];
  return JSON.stringify({active:!!queue, playing:!!(audio && !audio.paused),
    surah: it?it.surah:0, ayah: it?it.ayah:0, index:qIndex,
    total: queue?queue.items.length:0, title: queue?queue.title:'',
    label: it?it.label:''});
}
function emitState(){ fire('onPlaybackState', playbackState()); }
function playCurrent(){
  if(!queue) return;
  var it = queue.items[qIndex];
  if(!it){ stopPlayback(); return; }
  if(!audio) audio = new Audio();
  audio.src = it.url;
  audio.onended = function(){
    if(ayahLeft > 1){ ayahLeft--; return delayed(playCurrent); }
    if(qIndex < queue.items.length - 1){ qIndex++; ayahLeft = queue.repeatAyah||1; return delayed(playCurrent); }
    if(rangeLeft > 1){ rangeLeft--; qIndex = 0; ayahLeft = queue.repeatAyah||1; return delayed(playCurrent); }
    stopPlayback();
  };
  audio.onerror = function(){ /* skip broken ayah audio */ 
    if(qIndex < queue.items.length - 1){ qIndex++; playCurrent(); } else stopPlayback(); };
  if('mediaSession' in navigator){
    try{ navigator.mediaSession.metadata = new MediaMetadata({title: it.label||queue.title||'Zad', artist:'زاد Zad'});
      navigator.mediaSession.setActionHandler('play', resumePlayback);
      navigator.mediaSession.setActionHandler('pause', pausePlayback);
      navigator.mediaSession.setActionHandler('nexttrack', nextPlayback);
      navigator.mediaSession.setActionHandler('previoustrack', prevPlayback);
    }catch(e){}
  }
  audio.play().then(emitState).catch(emitState);
  emitState();
}
function delayed(fn){ var s = queue && queue.pauseSec ? queue.pauseSec*1000 : 0;
  if(s){ pauseTimer = setTimeout(fn, s); } else fn(); }
function playQueue(json){
  try{ queue = JSON.parse(json); }catch(e){ return; }
  qIndex = queue.index || 0; ayahLeft = queue.repeatAyah || 1; rangeLeft = queue.repeatRange || 1;
  playCurrent();
}
function pausePlayback(){ if(audio) audio.pause(); emitState(); }
function resumePlayback(){ if(audio) audio.play().catch(function(){}); emitState(); }
function nextPlayback(){ if(queue && qIndex < queue.items.length-1){ qIndex++; ayahLeft = queue.repeatAyah||1; playCurrent(); } }
function prevPlayback(){ if(queue && qIndex > 0){ qIndex--; ayahLeft = queue.repeatAyah||1; playCurrent(); } }
function stopPlayback(){ queue = null; if(pauseTimer) clearTimeout(pauseTimer);
  if(audio){ audio.pause(); audio.removeAttribute('src'); } emitState(); }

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
function scheduleReminders(json){
  var cfg; try{ cfg = JSON.parse(json); }catch(e){ return; }
  var LN = plugin('LocalNotifications'); if(!LN) return;
  LN.getPending().then(function(pend){
    var ids = (pend.notifications||[]).map(function(n){ return {id:n.id}; });
    return ids.length ? LN.cancel({notifications:ids}) : null;
  }).then(function(){
    var list = [], id = 1000, now = Date.now();
    function add(title, body, date, route){
      if(date.getTime() <= now + 5000) return;
      list.push({id:id++, title:title||'زاد Zad', body:body||'',
        schedule:{at:date, allowWhileIdle:true}, extra:{route:route||'home'}});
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
      var step = Math.max(1, cfg.hadith.intervalHours||6) * 3600e3;
      var startIdx = parseInt(localStorage.getItem('zad-hadith-idx')||'0',10) || 0;
      for(var i=0;i<24;i++){
        var item = cfg.hadith.items[(startIdx+i) % cfg.hadith.items.length];
        add(item.title, item.body, new Date(now + step*(i+1)), item.route||'home');
      }
      localStorage.setItem('zad-hadith-idx', String(startIdx+1));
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
          var when = new Date(d); when.setHours(Math.floor(h), Math.round((h%1)*60), 0, 0);
          var name = (cfg.prayer.names && cfg.prayer.names[ki]) || k;
          var body = String(cfg.prayer.bodyTemplate||'{prayer}').replace('{prayer}', name);
          add('🕌 ' + name, body, when, 'prayer');
        });
      }
    }
    /* iOS caps pending local notifications at 64 — keep the soonest. */
    list.sort(function(a,b){ return a.schedule.at - b.schedule.at; });
    list = list.slice(0, 60);
    if(list.length) return LN.schedule({notifications:list});
  }).catch(function(){});
}
function testNotification(title, body, delayMs){
  var LN = plugin('LocalNotifications'); if(!LN) return;
  LN.schedule({notifications:[{id:1999, title:title||'زاد Zad', body:body||'',
    schedule:{at:new Date(Date.now()+(delayMs||1500)), allowWhileIdle:true},
    extra:{route:'settings'}}]}).catch(function(){});
}

/* ---------- Compass ---------- */
var compassHandler = null;
function startCompass(){
  var attach = function(){
    compassHandler = function(e){
      var az = null;
      if(typeof e.webkitCompassHeading === 'number') az = e.webkitCompassHeading;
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

/* ---------- Machine translation (same free endpoints as Android) ---------- */
function translate(id, text, source, target){
  var done = function(out){ fire('onZadTranslate', id, out || null); };
  if(!text || !String(text).trim()) return done(null);
  var q = encodeURIComponent(String(text).slice(0, 4500));
  var urls = [
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl='+source+'&tl='+target+'&dt=t&q='+q,
    'https://api.mymemory.translated.net/get?q='+q+'&langpair='+source+'|'+target
  ];
  (function attempt(i){
    if(i >= urls.length) return done(null);
    fetch(urls[i]).then(function(r){ return r.json(); }).then(function(j){
      var out = null;
      if(Array.isArray(j) && Array.isArray(j[0])) out = j[0].map(function(s){ return s && s[0]; }).join('');
      else if(j && j.responseData) out = j.responseData.translatedText;
      if(out && out.trim() && out.trim() !== String(text).trim()) done(out); else attempt(i+1);
    }).catch(function(){ attempt(i+1); });
  })(0);
}

/* ---------- ZadNative ---------- */
window.ZadNative = {
  speechDiagnostics: function(){
    return 'engine=sherpa-quran-asr-tiny platform=ios modelReady=' +
      !!(plugin('ZadTasmee')) + ' bridge=capacitor';
  },
  openUrl: function(url){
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
  keepScreenOn: function(on){ /* iOS: no public API via Capacitor core; no-op.
    The native ZadTasmee plugin / a keep-awake plugin can implement this. */ },
  copyText: function(text){
    call('Clipboard','write',{string:String(text||'')}).catch(function(){
      if(navigator.clipboard) navigator.clipboard.writeText(String(text||'')); });
  },
  saveFile: function(name, mime, base64){
    call('Filesystem','writeFile',{path:name, data:base64, directory:'DOCUMENTS'})
      .then(function(){ fire('onZadFileSaved', true, name);
        return call('Share','share',{title:name,
          url:'file:///var/mobile/Documents/'+name}).catch(function(){}); })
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
  getPlaybackState: playbackState,
  scheduleReminders: scheduleReminders,
  testNotification: function(t,b){ testNotification(t,b,1500); },
  testNotificationInMinute: function(t,b){ testNotification(t,b,60000); },
  translate: translate,
  setWidgetConfig: function(json){
    /* iOS WidgetKit extension reads this from the App Group; storing it
       here keeps the contract until the widget target is added. */
    try{ localStorage.setItem('zad-widget-config', json); }catch(e){}
    call('ZadTasmee','setWidgetConfig',{config:json}).catch(function(){});
  },
  requestPinWidget: function(){ return false; },     /* iOS: user adds widgets manually */
  requestPinWidget4x2: function(){ return false; },
  notificationStatus: function(){
    return JSON.stringify({notif:notifGranted, exact:true, battery:true});
  },
  openNotificationSettings: function(){ call('App','openSettings').catch(function(){}); },
  openBatterySettings: function(){ call('App','openSettings').catch(function(){}); },
  openExactAlarmSettings: function(){ call('App','openSettings').catch(function(){}); },
  requestNotifications: function(){
    call('LocalNotifications','requestPermissions').then(function(r){
      notifGranted = r && r.display === 'granted';
      fire('onNotifPermResult', notifGranted, true);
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
  }
  window.ZadTasmee = {
    start: function(mode){ tasmee.start({mode:mode||'tasmee3'}).catch(function(e){
      fire('onZadTasmeeError', (e && e.message) || 'unavailable'); }); },
    stop: function(finalize){ tasmee.stop({finalize:!!finalize}).catch(function(){}); },
    diagnostics: function(){ return 'engine=sherpa-quran-asr-tiny platform=ios plugin=present'; }
  };
} else {
  /* Plugin not compiled in yet: report honestly instead of faking. */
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
      if(e && e.url) fire('onAuthDeepLink', e.url);
    });
    App.addListener('resume', function(){ fire('onAppResume'); refreshNotifStatus(); });
  }
}
var LN = plugin('LocalNotifications');
if(LN && LN.addListener){
  LN.addListener('localNotificationActionPerformed', function(e){
    var route = e && e.notification && e.notification.extra && e.notification.extra.route;
    if(route) fire('onZadOpenRoute', route);
  });
}
})();
