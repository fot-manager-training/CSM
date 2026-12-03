import {mkdir, appendFile, readdir, readFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {timingSafeEqual} from 'node:crypto';
import path from 'node:path';
const names = new Set(['page_view','active_visit','detail_view','menu_click','invitation_copy_intent','invitation_copied','invitation_manual','course_intent','course_opened','course_completed','course_uncompleted','assessment_action','assessment_completed','event_intent','favorite_click','category_click','link_click','outbound_click','control_click']);
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export const moscowDay = (time = Date.now()) => new Date(time + 3*3600000).toISOString().slice(0,10);
const shiftDay = (day, offset) => new Date(Date.parse(day+'T00:00:00Z') + offset*86400000).toISOString().slice(0,10);
const equal = (a,b) => {const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
export function createAnalytics({directory, username='admin', password='', now=Date.now, dashboardFile=new URL('../private/analytics.html',import.meta.url)}) {
  const ready = mkdir(directory,{recursive:true});
  let writes = Promise.resolve();
  const buckets = new Map();
  async function report() {
    await ready; await writes;
    const today=moscowDay(now()), first=shiftDay(today,-29), month=today.slice(0,7)+'-01';
    const days=new Map(), actions=new Map(), all=new Set(), calendar=new Set(), sections=new Map(), seen=new Set();
    const scanFrom=month<first?month:first;
    const files=(await readdir(directory)).filter(f=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)&&f.slice(0,10)>=scanFrom&&f.slice(0,10)<=today).sort();
    for (const file of files) {
      const lines=createInterface({input:createReadStream(path.join(directory,file)),crlfDelay:Infinity});
      for await (const line of lines) {
        let e;try{e=JSON.parse(line);}catch{continue;}
        if(!uuid.test(e.visitor||'')||seen.has(e.id))continue;seen.add(e.id);
        const day=moscowDay(e.time);if(day>today)continue;if(day>=month)calendar.add(e.visitor);if(day<first)continue;
        const visitors=days.get(day)||new Set();visitors.add(e.visitor);days.set(day,visitors);all.add(e.visitor);
        const key=JSON.stringify([e.name,e.page,e.target]), a=actions.get(key)||{name:e.name,page:e.page,target:e.target,count:0,visitors:new Set()};a.count++;a.visitors.add(e.visitor);actions.set(key,a);
        const s=sections.get(e.page)||{page:e.page,views:0,visitors:new Set()};if(e.name==='page_view')s.views++;s.visitors.add(e.visitor);sections.set(e.page,s);
      }
    }
    return {timezone:'Europe/Moscow',identity:'anonymous browser',from:first,to:today,dau:days.get(today)?.size||0,mau:all.size,calendarMonthActive:calendar.size,
      daily:Array.from({length:30},(_,i)=>{const day=shiftDay(first,i);return {day,visitors:days.get(day)?.size||0};}),
      sections:[...sections.values()].map(s=>({...s,visitors:s.visitors.size})),
      events:[...actions.values()].map(a=>({...a,visitors:a.visitors.size})).sort((a,b)=>b.count-a.count)};
  }
  return async (req,res,pathname) => {
    if(!['/api/analytics/collect','/api/analytics/report','/api/analytics/export.csv','/analytics','/analytics/'].includes(pathname))return false;
    const send=(status,body,type='application/json; charset=utf-8')=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(type.startsWith('application/json')?JSON.stringify(body):body);};
    if(pathname==='/api/analytics/collect') {
      if(req.method!=='POST'){send(405,{error:'POST required'});return true;}
      let same=false;try{same=new URL(req.headers.origin).host===req.headers.host;}catch{}
      if(!same||req.headers['sec-fetch-site']==='cross-site'){send(403,{error:'Origin rejected'});return true;}
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){send(415,{error:'JSON required'});return true;}
      const time=now(),ip=req.socket.remoteAddress;
      // nginx provides the real IP only on the dedicated deployment; it clears client input.
      const key=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip)?(req.headers['x-real-ip']||ip):ip;
      let b=buckets.get(key);if(!b||time-b.start>=60000){b={start:time,count:0};buckets.set(key,b);}
      if(buckets.size>5000)for(const [k,v] of buckets)if(time-v.start>=60000)buckets.delete(k);
      if(++b.count>6000){send(429,{error:'Rate limited'});return true;}
      try {
        req.setTimeout(10000,()=>req.destroy());
        let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>2048){send(413,{error:'Too large'});return true;}}
        const e=JSON.parse(body);
        if(!uuid.test(e.id||'')||!uuid.test(e.visitor||'')||!names.has(e.name)||!['home','events','cases','partners','learning'].includes(e.page)||typeof e.target!=='string'||e.target.length>180) {send(400,{error:'Invalid event'});return true;}
        const row=JSON.stringify({id:e.id,visitor:e.visitor,name:e.name,page:e.page,target:e.target,time})+'\n';
        const write=writes.catch(()=>{}).then(async()=>{await ready;await appendFile(path.join(directory,moscowDay(time)+'.jsonl'),row,{mode:0o600});});writes=write;await write;
        send(202,{ok:true});
      }catch{if(!res.destroyed)send(400,{error:'Event not recorded'});}
      return true;
    }
    if(!password){send(503,{error:'Analytics credentials not configured'});return true;}
    if(!equal(req.headers.authorization||'','Basic '+Buffer.from(username+':'+password).toString('base64'))) {res.setHeader('WWW-Authenticate','Basic realm="DTaaS analytics", charset="UTF-8"');send(401,{error:'Authentication required'});return true;}
    if(req.method!=='GET'){send(405,{error:'GET required'});return true;}
    try {
      if(pathname==='/analytics'||pathname==='/analytics/')send(200,await readFile(dashboardFile,'utf8'),'text/html; charset=utf-8');
      else {const data=await report();if(pathname.endsWith('.csv')){res.setHeader('Content-Disposition','attachment; filename="dtaas-events.csv"');const quote=s=>'"'+String(s).replaceAll('"','""')+'"';send(200,'\ufeff'+[['event','section','target','count','unique_browsers'],...data.events.map(e=>[e.name,e.page,/^[=+@-]/.test(e.target)?"'"+e.target:e.target,e.count,e.visitors])].map(row=>row.map(quote).join(',')).join('\r\n'),'text/csv; charset=utf-8');}else send(200,data);}
    }catch{send(500,{error:'Report unavailable'});}
    return true;
  };
}
