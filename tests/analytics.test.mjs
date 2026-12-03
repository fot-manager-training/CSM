import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {randomUUID} from 'node:crypto';
import vm from 'node:vm';
import {createAnalytics,moscowDay} from '../server/analytics.mjs';

export async function verifyAnalytics(){
 const directory=await mkdtemp(path.join(os.tmpdir(),'dtaas-analytics-'));
 let time=Date.parse('2026-12-03T22:00:00Z');
 const api=createAnalytics({directory,password:'test-password',now:()=>time});
 const base='https://dtaas-platform.ru';
 async function request(url,options={}){
  const headers=Object.fromEntries(Object.entries(options.headers||{}).map(([k,v])=>[k.toLowerCase(),v]));headers.host='dtaas-platform.ru';
  const req=Readable.from(options.body?[options.body]:[]);Object.assign(req,{method:options.method||'GET',headers,socket:{remoteAddress:'127.0.0.1'},setTimeout:()=>{}});
  let status,body='';const res={destroyed:false,setHeader:()=>{},writeHead:s=>{status=s;},end:b=>{body=b;}};
  await api(req,res,new URL(url).pathname);
  return {status,json:async()=>JSON.parse(body),text:async()=>body};
 }
 const auth={Authorization:'Basic '+Buffer.from('admin:test-password').toString('base64')};
 const visitor=randomUUID(),other=randomUUID();
 const event=(v=visitor,name='page_view')=>({id:randomUUID(),visitor:v,name,page:'events',target:''});
 const post=(body,origin=base)=>request(base+'/api/analytics/collect',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
 const report=async()=>{const r=await request(base+'/api/analytics/report',{headers:auth});assert.equal(r.status,200);return r.json();};
 try{
  assert.equal(moscowDay(time),'2026-12-04');
  assert.equal((await request(base+'/api/analytics/report')).status,401);
  assert.equal((await post(event(),'https://evil.test')).status,403);
  assert.equal((await post({...event(),visitor:'bad'})).status,400);
  assert.equal((await post({...event(),name:'unapproved'})).status,400);
  assert.equal((await post({...event(),target:'x'.repeat(3000)})).status,413);
  const copied=event(visitor,'invitation_copied');copied.target='accelerator';
  for(const row of [event(),copied,copied,event(other)])assert.equal((await post(row)).status,202);
  let r=await report();assert.equal(r.dau,2);assert.equal(r.mau,2);assert.equal(r.events.find(e=>e.name==='invitation_copied').count,1);assert.equal(r.sections[0].views,2);
  time+=86400000;
  assert.equal((await post(event())).status,202);
  r=await report();assert.equal(r.dau,1);assert.equal(r.mau,2);assert.equal(r.daily.at(-2).visitors,2);assert.equal(r.daily.at(-1).visitors,1);
  time+=29*86400000;
  r=await report();assert.equal(r.dau,0);assert.equal(r.mau,1);assert.equal(r.events.some(e=>e.name==='invitation_copied'),false);
  time-=30*86400000;
  assert.equal((await request(base+'/analytics',{headers:auth})).status,200);
  const csv=await request(base+'/api/analytics/export.csv',{headers:auth});assert.equal(csv.status,200);assert.match(await csv.text(),/invitation_copied/);
  // Logs contain only the selected event fields.
  const log=await readFile(path.join(directory,'2026-12-04.jsonl'),'utf8');assert.doesNotMatch(log,/test-password|127\.0\.0\.1|Authorization/);
  time=Date.parse('2026-12-01T10:00:00Z');await post(event(randomUUID()));
  time=Date.parse('2026-12-31T10:00:00Z');r=await report();assert.equal(r.mau,2);assert.equal(r.calendarMonthActive,3);
 } finally {await rm(directory,{recursive:true,force:true});}
}
export async function verifyAnalyticsClient(){
 const code=await readFile(new URL('../public/analytics.js',import.meta.url),'utf8');
 const listeners={},sent=[],storage=new Map();let interval;
 const context={crypto:{randomUUID},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},location:{hash:'',origin:'https://dtaas-platform.ru'},document:{body:{dataset:{page:'events'}},hidden:false,addEventListener:(n,fn)=>listeners[n]=fn},window:{addEventListener:()=>{}},navigator:{sendBeacon:(url,body)=>{sent.push({url,body});return true;}},Blob,URL,Date,setInterval:fn=>{interval=fn;},fetch:()=>{throw Error('Beacon should be used');}};
 vm.runInNewContext(code,context);
 assert.equal(sent.length,1);
 const click=el=>listeners.click({target:{closest:()=>({disabled:false,closest:()=>null,dataset:{},matches:()=>false,tagName:'BUTTON',...el})}});
 click({matches:()=>true,dataset:{copyInvitation:'accelerator'}});
 context.window.dtaasTrack('invitation_copied','accelerator');
 const events=await Promise.all(sent.map(async s=>JSON.parse(await s.body.text())));
 assert.deepEqual(events.map(e=>e.name),['page_view','invitation_copy_intent','invitation_copied']);
 assert.equal(new Set(events.map(e=>e.visitor)).size,1);assert.equal(new Set(events.map(e=>e.id)).size,3);
 context.document.hidden=true;interval();assert.equal(sent.length,3);
}
test('analytics persists events, authenticates reports and counts Moscow DAU/MAU',verifyAnalytics);
test('analytics client distinguishes copy intent from success and keeps browser identity',verifyAnalyticsClient);
