const baseURL=new URL(self.registration.scope);
// 只保留本机静音偏好；不缓存聊天、通知内容或附件。
let muted = false;
function notificationPreference(value) {
  if(typeof value==='boolean')muted=value;
  return new Promise(resolve=>{
    let opening;try{opening=indexedDB.open('tt-notification-preferences',1);}catch{return resolve(muted);}
    opening.onupgradeneeded=()=>{if(!opening.result.objectStoreNames.contains('preferences'))opening.result.createObjectStore('preferences');};
    opening.onerror=()=>resolve(muted);
    opening.onsuccess=()=>{
      const db=opening.result,tx=db.transaction('preferences',typeof value==='boolean'?'readwrite':'readonly'),store=tx.objectStore('preferences');
      tx.oncomplete=()=>{db.close();resolve(muted);};tx.onerror=tx.onabort=()=>{db.close();resolve(muted);};
      if(typeof value==='boolean')store.put(value,'muted');
      else {const read=store.get('muted');read.onsuccess=()=>{muted=read.result===true;};}
    };
  });
}
self.addEventListener('message',event=>{
  if(event.data?.t==='notification_preferences'&&typeof event.data.muted==='boolean')event.waitUntil(notificationPreference(event.data.muted));
});
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(notificationPreference().then(silent=>self.registration.showNotification(data.title || '小螃蟹', {
    body: data.body || '',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    silent,
    icon: new URL('icon-180.png',baseURL).href,
    badge: new URL('icon-180.png',baseURL).href,
    data: { url: baseURL.href },
  })));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find((c) => new URL(c.url).origin===baseURL.origin&&new URL(c.url).pathname.startsWith(baseURL.pathname));
    if (open) return open.focus();
    return self.clients.openWindow(baseURL.href);
  })());
});
