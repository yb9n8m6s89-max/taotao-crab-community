'use strict';
function slotFor(task, now = new Date()) {
  if(!task || typeof task!=='object' || (task.time!=null && typeof task.time!=='string') || (task.date!=null && typeof task.date!=='string')) return null;
  const [hh, mm] = (task.time || '09:00').split(':').map(Number);
  const d = new Date(now);
  if (task.repeat === 'hourly') {
    d.setMinutes(mm, 0, 0);
    if (d > now) d.setHours(d.getHours() - 1);
    return d;
  }
  if (task.repeat === 'once') {
    const [y, mo, da] = (task.date || '').split('-').map(Number);
    return y ? new Date(y, mo - 1, da, hh, mm) : null;
  }
  d.setHours(hh, mm, 0, 0);
  // 找到最近一个已经到点的时刻
  for (let i = 0; i < 8; i++) {
    const ok = d <= now && (task.repeat === 'daily' || (task.repeat === 'weekdays' && d.getDay() >= 1 && d.getDay() <= 5) || (task.repeat === 'weekly' && d.getDay() === Number(task.weekday ?? 1)));
    if (ok) return d;
    d.setDate(d.getDate() - 1);
  }
  return null;
}

function isDue(task,now=new Date()) {
  const slot=slotFor(task,now);
  return !!slot && (task.lastRun || task.createdAt || 0)<slot.getTime() && now>=slot && now-slot<12*3600*1000;
}
module.exports={slotFor,isDue};
