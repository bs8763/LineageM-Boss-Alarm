import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/store.js';
import {Service} from '../src/service.js';
import {createApp} from '../server.js';
import {parseKst,commandDefinitions} from '../src/discord.js';
const env={CLAN_TOKEN:'clan-test-'.repeat(4),ADMIN_TOKEN:'admin-test-'.repeat(4)};
test('local persistence, rollback, concurrent updates and pre-change backups',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'boss-test-'));const file=path.join(dir,'state.json');const store=new Store({url:'',file});await store.init();const service=new Service(store);
 try{const future=new Date(Date.now()+3600000).toISOString();await service.action({id:'서드',action:'schedule',time:future});await Promise.all([service.action({id:'서드',action:'miss'}),service.action({id:'서드',action:'miss'})]);assert.equal((await service.read()).bosses[0].misses,2);
 const before=await service.read();await assert.rejects(store.transaction(s=>{s.bosses=[];throw Error('fail');}));assert.deepEqual(await service.read(),before);assert.ok((await store.backups()).length>=3);
 await service.action({id:'서드',action:'schedule',time:new Date(Date.now()-3*3600000).toISOString()});await service.tick();assert.equal((await service.read()).bosses[0].misses,2);
 await store.close();const second=new Store({url:'',file});await second.init();assert.equal((await new Service(second).read()).bosses[0].misses,2);await second.close();
 }finally{await store.close();await fs.rm(dir,{recursive:true,force:true});}
});
test('HTTP auth, old API shape, admin enforcement and invalid restore safety',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'boss-api-'));const store=new Store({url:'',file:path.join(dir,'state.json')});await store.init();const service=new Service(store);const server=createApp(service,env).listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
 const request=(p,method='GET',body,token=env.CLAN_TOKEN)=>fetch(origin+p,{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
 try{
 assert.equal((await fetch(origin+'/api/bosses')).status,401);
 assert.equal((await fetch(origin+'/readyz')).status,200);
 const r=await request('/api/bosses');assert.equal(r.status,200);assert.equal((await r.json()).length,31);
 assert.equal((await request('/api/bosses','POST',{name:'서드',time:new Date(Date.now()+3600000).toISOString()})).status,200);
 assert.equal((await request('/api/admin/reset','POST',{confirm:'RESET'})).status,401);
 assert.equal((await request('/api/bosses/boss-01/action','POST',{action:'clear'})).status,400);
 assert.equal((await request('/api/bosses/boss-01/action','POST',{action:'miss',expectedVersion:0})).status,409);
 const backup=await (await request('/api/admin/backup','GET',undefined,env.ADMIN_TOKEN)).json();
 assert.equal((await request('/api/admin/restore','POST',{confirm:'RESTORE',snapshot:{}},env.ADMIN_TOKEN)).status,400);
 assert.equal((await request('/api/admin/reset','POST',{confirm:'RESET'},env.ADMIN_TOKEN)).status,200);
 assert.equal((await request('/api/admin/restore','POST',{confirm:'RESTORE',snapshot:backup},env.ADMIN_TOKEN)).status,200);
 assert.equal((await service.read()).bosses[0].time,backup.bosses[0].time);
 const staticPage=await fetch(origin+'/');assert.ok(staticPage.headers.get('content-security-policy').includes("script-src 'self'"));assert.equal(staticPage.status,200);
 }finally{await new Promise(resolve=>server.close(resolve));await store.close();await fs.rm(dir,{recursive:true,force:true});}
});
test('Render refuses ephemeral storage',()=>assert.throws(()=>new Store({url:'',requireDatabase:true})));
test('Discord KST rejects nonexistent dates; commands serialize',()=>{assert.equal(parseKst('2026-10-28 19:30'),'2026-10-28T10:30:00.000Z');assert.throws(()=>parseKst('2026-02-30 19:30'));assert.throws(()=>parseKst('2026-10-28 25:00'));assert.equal(commandDefinitions().length,6);});
test('PostgreSQL persists across clients, rolls back and serializes competing instances',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const a=new Store({url:process.env.TEST_DATABASE_URL}),b=new Store({url:process.env.TEST_DATABASE_URL});await a.init();await b.init();const sa=new Service(a),sb=new Service(b);
 try{await sa.reset('ci');await sa.action({id:'서드',action:'schedule',time:new Date(Date.now()+3600000).toISOString()});await Promise.all(Array.from({length:10},(_,i)=>(i%2?sa:sb).action({id:'서드',action:'miss'})));assert.equal((await sa.read()).bosses[0].misses,10);const before=await sa.read();await assert.rejects(b.transaction(s=>{s.bosses=[];throw Error('rollback');}));assert.deepEqual(await sa.read(),before);assert.ok((await a.backups()).length>0);await Promise.all([sa.messageAction({messageId:'1564906069317255299',id:'서드',action:'miss',actor:'ci-message'}),sb.messageAction({messageId:'1564906069317255299',id:'서드',action:'miss',actor:'ci-message'})]);assert.equal((await sa.read()).bosses[0].misses,11);const c=new Store({url:process.env.TEST_DATABASE_URL});await c.init();try{const replay=await new Service(c).messageAction({messageId:'1564906069317255299',id:'서드',action:'miss',actor:'ci-message'});assert.equal(replay.duplicate,true);assert.equal((await new Service(c).read()).bosses[0].misses,11);}finally{await c.close();}
 const opening=new Date(Date.now()-60000).toISOString();
 const beforeOpen=await sa.read();
 const [firstOpen,secondOpen]=await Promise.all([sa.serverOpen(opening,'ci'),sb.serverOpen(opening,'ci')]);
 assert.equal([firstOpen.duplicate,secondOpen.duplicate].filter(x=>x===false).length,1);
 const applied=firstOpen.duplicate?secondOpen:firstOpen;
 const changed=await sb.read();
 assert.equal(changed.bosses.find(x=>x.id===applied.updated[0].id).time,applied.updated[0].time);
 assert.equal(changed.bosses.find(x=>x.name==='바포메트').time,beforeOpen.bosses.find(x=>x.name==='바포메트').time);
 await sb.undo(applied.eventId,'ci');
 const restored=await sa.read();
 assert.equal(restored.bosses.find(x=>x.id===applied.updated[0].id).time,beforeOpen.bosses.find(x=>x.id===applied.updated[0].id).time);
 }finally{await a.close();await b.close();}
});

test('signed sessions survive reconnect and revoke on a role password change',async()=>{
 const settings={...env};
 const service={store:{pool:null},read:async()=>({revision:1})};
 const server=createApp(service,settings).listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 const request=(token,method='GET')=>fetch('http://127.0.0.1:'+server.address().port+'/api/session',{
  method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
  body:method==='POST'?'{}':undefined
 });
 try{
  const clan=await (await request(settings.CLAN_TOKEN,'POST')).json();
  const admin=await (await request(settings.ADMIN_TOKEN,'POST')).json();
  assert.match(clan.token,/^s1\.clan\./);
  assert.equal(clan.admin,false);
  assert.equal(admin.admin,true);
  assert.equal((await request(admin.token)).status,200);
  assert.equal((await request(clan.token,'POST')).status,401);
  assert.equal((await request(clan.token.replace('.clan.','.admin.'))).status,401);
  settings.CLAN_TOKEN='rotated-clan-test-'.repeat(3);
  assert.equal((await request(clan.token)).status,401);
  assert.equal((await request(env.CLAN_TOKEN)).status,401);
  assert.equal((await request(admin.token)).status,200);
  assert.equal((await request(settings.CLAN_TOKEN)).status,200);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test('admin changes are audited, versioned, persistent and visible to Discord service',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'boss-admin-'));
 const file=path.join(dir,'state.json');
 const store=new Store({url:'',file});
 const service=new Service(store);
 await store.init();
 const server=createApp(service,env).listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 const request=(path,method='GET',body,token=env.ADMIN_TOKEN)=>fetch('http://127.0.0.1:'+server.address().port+path,{
  method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Boss-Actor':encodeURIComponent('당번')},
  body:body===undefined?undefined:JSON.stringify(body)
 });
 try{
  const create=await request('/api/admin/bosses','POST',{name:'검증 보스',intervalMinutes:120,autoMiss:false});
  assert.equal(create.status,201);
  const boss=await create.json();
  const oldSpawn=new Date(Date.now()-30*60000).toISOString();
  const scheduled=await request('/api/bosses/'+boss.id+'/action','POST',{action:'schedule',time:oldSpawn,expectedVersion:boss.version});
  assert.equal(scheduled.status,200);
  const active=await scheduled.json();
  assert.equal((await service.read()).bosses.find(row=>row.id===boss.id).time,oldSpawn);
  assert.equal((await request('/api/admin/bosses/bulk','POST',{changes:[
   {id:boss.id,hidden:true,expectedVersion:active.version},
   {id:'boss-01',mapNumber:'new',expectedVersion:99999}
  ]})).status,409);
  assert.equal((await service.read()).bosses.find(row=>row.id===boss.id).hidden,undefined);
  const bulk=await request('/api/admin/bosses/bulk','POST',{changes:[{id:boss.id,hidden:true,expectedVersion:active.version}]});
  assert.equal(bulk.status,200);
  const [hidden]=await bulk.json();
  const clanBoard=await request('/api/bosses','GET',undefined,env.CLAN_TOKEN);
  assert.equal((await clanBoard.json()).some(row=>row.id===boss.id),false);
  assert.equal(clanBoard.headers.get('X-Boss-Maintenance'),'false');
  assert.ok(Number.isFinite(Date.parse(clanBoard.headers.get('X-Boss-Server-Time'))));
  assert.equal((await request('/api/admin/maintenance','PATCH',{enabled:true})).status,200);
  await assert.rejects(service.action({id:'boss-01',action:'cut',actor:'discord:test'}),error=>error.status===423);
  assert.deepEqual(await store.schedule(),[]);
  assert.equal((await request('/api/bosses/boss-01/action','POST',{action:'cut'},env.CLAN_TOKEN)).status,423);
  const backup=await (await request('/api/admin/backup')).json();
  assert.equal((await request('/api/admin/bosses/'+boss.id+'?expectedVersion='+active.version,'DELETE')).status,409);
  assert.equal((await request('/api/admin/bosses/'+boss.id+'?expectedVersion='+hidden.version,'DELETE')).status,200);
  assert.equal((await request('/api/admin/bosses/boss-01','DELETE')).status,200);
  const adminBoard=await request('/api/bosses');
  assert.equal(adminBoard.headers.get('X-Boss-Maintenance'),'true');
  assert.equal((await adminBoard.json()).some(row=>[boss.id,'boss-01'].includes(row.id)),false);
  const reopened=new Store({url:'',file});
  await reopened.init();
  try{
   const saved=await new Service(reopened).read();
   assert.equal(saved.maintenance,true);
   assert.equal(saved.bosses.find(row=>row.id===boss.id).deleted,true);
   assert.equal(saved.bosses.find(row=>row.id==='boss-01').deleted,true);
  }finally{await reopened.close();}
  const audit=await (await request('/api/admin/audit')).json();
  assert.ok(audit.some(row=>row.action==='maintenance'&&row.actor==='web:admin:당번'));
  assert.ok(audit.some(row=>row.action==='configure'&&row.settings.hidden&&row.previousSettings.hidden===false));
  const csv=await request('/api/history.csv','GET',undefined,env.CLAN_TOKEN);
  assert.equal(csv.status,200);
  const exported=await csv.text();
  assert.match(exported,/시간 \(KST\)/);
  assert.doesNotMatch(exported,/검증 보스/);
  assert.equal((await request('/api/admin/restore','POST',{confirm:'RESTORE',snapshot:backup})).status,200);
  assert.equal((await service.read()).bosses.find(row=>row.id===boss.id).deleted,false);
 }finally{
  await new Promise(resolve=>server.close(resolve));
  await store.close();
  await fs.rm(dir,{recursive:true,force:true});
 }
});

async function verifyPasswordRotation(store, reopen){
 const service=new Service(store);
 const server=createApp(service,env).listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const request=(path,token,method='GET',body)=>fetch(origin+path,{
  method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
  body:body===undefined?undefined:JSON.stringify(body)
 });
 const login=async password=>{
  const response=await request('/api/session',password,'POST',{});
  assert.equal(response.status,200);
  return (await response.json()).token;
 };
 const rotate=(token,role,newPassword,currentPassword=env.ADMIN_TOKEN)=>
  request('/api/admin/password',token,'PATCH',{role,newPassword,currentPassword});
 const newClan='new-clan-password-for-test';
 const newAdmin='new-admin-password-for-test';
 try{
  const before=await service.read();
  const clan=await login(env.CLAN_TOKEN);
  const admin=await login(env.ADMIN_TOKEN);
  assert.equal((await rotate(clan,'clan',newClan)).status,403);
  assert.equal((await rotate(admin,'clan',newClan,'wrong')).status,403);
  assert.equal((await rotate(admin,'clan',env.ADMIN_TOKEN)).status,400);
  assert.equal((await rotate(admin,'clan','too-short')).status,400);
  const changed=await rotate(admin,'clan',newClan);
  assert.equal(changed.status,200);
  assert.deepEqual(await changed.json(),{reauthenticate:false});
  assert.equal((await request('/api/bosses',clan)).status,401);
  assert.equal((await request('/api/session',env.CLAN_TOKEN,'POST',{})).status,401);
  assert.equal((await request('/api/session',admin)).status,200);
  const currentClan=await login(newClan);

  const results=await Promise.all([rotate(admin,'admin',newAdmin),rotate(admin,'admin',newAdmin)]);
  assert.equal(results.filter(response=>response.status===200).length,1);
  assert.ok(results.some(response=>[401,409].includes(response.status)));
  assert.deepEqual(await results.find(response=>response.status===200).json(),{reauthenticate:true});
  assert.equal((await request('/api/session',admin)).status,401);
  assert.equal((await request('/api/session',env.ADMIN_TOKEN)).status,401);
  assert.equal((await request('/api/session',currentClan)).status,200);
  const currentAdmin=await login(newAdmin);
  assert.deepEqual(await service.read(),before);
  const backup=await (await request('/api/admin/backup',currentAdmin)).json();
  const credentials=await store.readCredentials();
  for(const role of ['clan','admin']){
   assert.ok(credentials[role].digest);
   for(const secret of Object.values(credentials[role])) assert.ok(!JSON.stringify(backup).includes(secret));
  }
  assert.ok(!JSON.stringify(credentials).includes(newClan));
  assert.ok(!JSON.stringify(credentials).includes(newAdmin));
  const restored=await request('/api/admin/restore',currentAdmin,'POST',{confirm:'RESTORE',snapshot:backup});
  assert.equal(restored.status,200);
  assert.equal((await request('/api/session',clan)).status,401);
  assert.deepEqual(await store.readCredentials(),credentials);
  const second=await reopen();
  try{
   await second.init();
   assert.deepEqual(await second.readCredentials(),credentials);
  }finally{await second.close();}
 }finally{await new Promise(resolve=>server.close(resolve));}
}

test('administrator rotation revokes sessions and persists separately from board backups',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'boss-credentials-'));
 const options={url:'',file:path.join(dir,'state.json')};
 const store=new Store(options);
 try{
  await store.init();
  await verifyPasswordRotation(store,()=>new Store(options));
 }finally{await store.close();await fs.rm(dir,{recursive:true,force:true});}
});

test('PostgreSQL credential rotation is visible on a fresh connection',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const root=new Store({url:process.env.TEST_DATABASE_URL});
 const schema='credentials_'+process.pid;
 let store;
 try{
  await root.pool.query('CREATE SCHEMA '+schema);
  const url=new URL(process.env.TEST_DATABASE_URL);
  url.searchParams.set('options','-c search_path='+schema);
  const options={url:url.href};
  store=new Store(options);
  await store.init();
  await verifyPasswordRotation(store,()=>new Store(options));
 }finally{
  await store?.close();
  try{await root.pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');}
  finally{await root.close();}
 }
});
