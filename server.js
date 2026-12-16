import express from 'express';
import {createHmac,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Store} from './src/store.js';
import {Service} from './src/service.js';
import {DomainError} from './src/domain.js';
import {startDiscord,parseServerOpenKst} from './src/discord.js';
function match(a,b){if(typeof a!=='string'||!b)return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
const {version}=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8'));
function signSession(payload,password){
 return createHmac('sha256',password).update('lineagem-boss-session:'+payload).digest('base64url');
}
function createSession(role,password){
 const data='s1.'+role+'.'+randomBytes(24).toString('base64url');
 return data+'.'+signSession(data,password);
}
const derivePassword=promisify(scrypt);
const roles=['admin','clan'];
const sessionPattern=/^(s1\.(admin|clan)\.[A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{43})$/;
function bootstrapPassword(role,env){
 return role==='clan'?env.CLAN_TOKEN:env.ADMIN_TOKEN!==env.CLAN_TOKEN?env.ADMIN_TOKEN:null;
}
function signingKey(role,credentials,env){
 return credentials[role]?.signingKey??bootstrapPassword(role,env);
}
async function matchesPassword(raw,role,credentials,env){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>512)return false;
 const saved=credentials[role];
 if(!saved)return match(raw,bootstrapPassword(role,env));
 const digest=await derivePassword(raw,saved.salt,32);
 return match(digest.toString('base64url'),saved.digest);
}
async function authenticate(raw,credentials,env,passwordOnly){
 if(!raw)return null;
 const signed=raw.match(sessionPattern);
 if(signed){
  if(passwordOnly)return null;
  const key=signingKey(signed[2],credentials,env);
  return key&&match(signed[3],signSession(signed[1],key))?signed[2]:null;
 }
 for(const role of roles){
  if(await matchesPassword(raw,role,credentials,env))return role;
 }
 return null;
}
function expectedVersion(req){
 const value=req.query.expectedVersion??req.body?.expectedVersion;
 if(value===undefined)return undefined;
 const parsed=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
 if(!Number.isSafeInteger(parsed)||parsed<0)throw new DomainError('보스 버전은 0 이상의 정수여야 합니다');
 return parsed;
}
function csvCell(value){
 let text=String(value??'');
 if(/^[\t\r\n]|^\s*[=+@-]/u.test(text))text="'"+text;
 return '"'+text.replaceAll('"','""')+'"';
}
function visibleHistory(state,role){
 if(role==='admin')return state.history;
 const hidden=new Set(state.bosses.filter(b=>b.hidden).map(b=>b.id));
 return state.history.filter(e=>!hidden.has(e.bossId)).map(e=>{
  if(e.action==='server-open'){
   const {previous,previousAlarmKeys,supersededAlarmIds,...entry}=e;
   return {...entry,updated:e.updated?.filter(b=>!hidden.has(b.id))};
  }
  return e;
 });
}
function kstTime(value){
 const time=Date.parse(value);
 return Number.isFinite(time)?new Date(time+9*3600000).toISOString().slice(0,19).replace('T',' '):'';
}
export function createApp(service,env=process.env){
 const app=express();app.disable('x-powered-by');if(env.RENDER==='true')app.set('trust proxy',1);
 const limits=new Map();const limiter=(req,res,next)=>{const now=Date.now(),key=req.ip,slot=limits.get(key)||{at:now,count:0};if(now-slot.at>=60000){slot.at=now;slot.count=0;}limits.set(key,slot);if(++slot.count>120)return res.status(429).json({error:'요청이 많습니다. 잠시 후 재시도하세요'});if(limits.size>10000)for(const [k,v]of limits)if(now-v.at>60000)limits.delete(k);next();};
 app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});next();});
 app.use('/api',limiter,express.json({limit:'2mb'}),(req,res,next)=>{res.set('Cache-Control','no-store');next();});
 app.get('/healthz',(_,res)=>res.json({ok:true}));
 app.get('/readyz',async(_,res)=>{res.set('Cache-Control','no-store');try{await service.store.ping();if(!service.store.pool&&(env.NODE_ENV==='production'||env.RENDER==='true'))return res.status(503).json({ok:false,persistent:false});res.json({ok:true,persistent:Boolean(service.store.pool)});}catch{res.status(503).json({ok:false});}});
 const wrap=fn=>(req,res,next)=>Promise.resolve().then(()=>fn(req,res,next)).catch(next);
 const auth=(admin=false,passwordOnly=false)=>wrap(async(req,res,next)=>{
  const header=req.headers.authorization;
  const raw=typeof header==='string'&&/^Bearer /i.test(header)?header.slice(7):undefined;
  req.credentials=await service.store.readCredentials?.()??{};
  const role=await authenticate(raw,req.credentials,env,passwordOnly);
  if(!role||(admin&&role!=='admin'))return res.status(role&&!match(raw,env.CLAN_TOKEN)?403:401).json({error:admin?'관리자 키가 필요합니다':'혈맹 접속 키가 필요합니다'});
  let name='';
  try{name=decodeURIComponent(req.get('X-Boss-Actor')||'').trim();}catch{return res.status(400).json({error:'입력자 이름 형식 오류'});}
  if(name.length>40||/[\p{Cc}\p{Cf}]/u.test(name))return res.status(400).json({error:'입력자는 40자 이하로 입력하세요'});
  req.role=role;
  req.actor='web:'+role+(name?':'+name:'');
  next();
 });
 app.use('/api',(req,res,next)=>{if(['POST','PATCH'].includes(req.method)&&(!req.body||typeof req.body!=='object'||Array.isArray(req.body)))return res.status(400).json({error:'JSON 객체 요청이 필요합니다'});next();});
 const metadata=(req,state)=>({admin:req.role==='admin',passwordRotation:true,persistent:Boolean(service.store.pool),maintenance:Boolean(state.maintenance),serverTime:new Date().toISOString(),version,revision:state.revision});
 app.get('/api/session',auth(),wrap(async(req,res)=>res.json(metadata(req,await service.read()))));
 app.post('/api/session',auth(false,true),wrap(async(req,res)=>{
  const state=await service.read();
  res.json({...metadata(req,state),token:createSession(req.role,signingKey(req.role,req.credentials,env))});
 }));
 app.patch('/api/admin/password',auth(true),wrap(async(req,res)=>{
  const {role,currentPassword,newPassword}=req.body;
  if(!roles.includes(role)||typeof newPassword!=='string'||!/^[!-~]{24,128}$/.test(newPassword)||sessionPattern.test(newPassword)){
   throw new DomainError('새 비밀번호는 영문·숫자·기호로 공백 없이 24~128자 입력하세요');
  }
  const previous=req.credentials;
  if(!await matchesPassword(currentPassword,'admin',previous,env)){
   throw new DomainError('현재 관리자 비밀번호가 올바르지 않습니다',403);
  }
  for(const existingRole of roles){
   if(match(newPassword,bootstrapPassword(existingRole,env))||await matchesPassword(newPassword,existingRole,previous,env)){
    throw new DomainError('새 비밀번호는 기존 관리자·혈맹 비밀번호와 달라야 합니다');
   }
  }
  const salt=randomBytes(16).toString('base64url');
  const digest=(await derivePassword(newPassword,salt,32)).toString('base64url');
  const next={...previous,[role]:{salt,digest,signingKey:randomBytes(32).toString('base64url')}};
  if(!await service.store.replaceCredentials(previous,next)){
   throw new DomainError('다른 비밀번호 변경이 먼저 적용되었습니다. 다시 로그인하여 확인하세요',409);
  }
  res.json({reauthenticate:role==='admin'});
 }));
 app.get('/api/bosses',auth(),wrap(async(req,res)=>{
  const state=await service.read();
  const {maintenance,serverTime}=metadata(req,state);
  res.set({'X-Boss-Maintenance':String(maintenance),'X-Boss-Server-Time':serverTime});
  res.json(state.bosses.filter(b=>!b.deleted&&(req.role==='admin'||!b.hidden)).sort((a,b)=>(a.time||'z').localeCompare(b.time||'z')));
 }));
 app.get('/api/history',auth(),wrap(async(req,res)=>{
  const state=await service.read();
  res.json(visibleHistory(state,req.role).slice(-200).reverse());
 }));
 app.get('/api/history.csv',auth(),wrap(async(req,res)=>{
  const state=await service.read();
  const rows=[['기록 번호','기록 시간 (KST)','실제 컷 시간 (KST)','보스','동작','입력자','다음 출현 (KST)','취소 시간 (KST)','점검 여부'],...visibleHistory(state,req.role).map(e=>[e.id,kstTime(e.at),kstTime(e.occurredAt),e.name,e.action,e.actor,kstTime(e.time),kstTime(e.undoneAt),e.enabled])];
  res.attachment('boss-history-'+new Date().toISOString().slice(0,10)+'.csv').type('text/csv').send('\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n');
 }));
 app.get('/api/admin/audit',auth(true),wrap(async(_,res)=>{
  const state=await service.read();
  res.json(state.history.filter(e=>!['cut','miss','schedule','auto-miss'].includes(e.action)).reverse());
 }));
 app.patch('/api/admin/maintenance',auth(true),wrap(async(req,res)=>res.json(await service.setMaintenance(req.body.enabled,req.actor))));
 app.post('/api/admin/bosses/bulk',auth(true),wrap(async(req,res)=>res.json(await service.configureBulk(req.body.changes,req.actor))));
 app.post('/api/admin/bosses',auth(true),wrap(async(req,res)=>res.status(201).json(await service.addBoss(req.body,req.actor))));
 app.delete('/api/admin/bosses/:id',auth(true),wrap(async(req,res)=>res.json(await service.deleteBoss(req.params.id,expectedVersion(req),req.actor))));
 app.post('/api/bosses',auth(),wrap(async(req,res)=>res.json(await service.action({id:req.body.id||req.body.name,action:'schedule',time:req.body.time,expectedVersion:req.body.expectedVersion,actor:req.actor}))));
 app.post('/api/bosses/:id/action',auth(),wrap(async(req,res)=>{if(!['cut','miss','schedule'].includes(req.body.action))return res.status(400).json({error:'컷·멍·예약만 허용됩니다'});res.json(await service.action({id:req.params.id,action:req.body.action,time:req.body.time,expectedVersion:req.body.expectedVersion,actor:req.actor}));}));
 app.delete('/api/bosses/:name',auth(true),wrap(async(req,res)=>res.json(await service.action({id:req.params.name,action:'clear',expectedVersion:expectedVersion(req),actor:req.actor}))));
 app.patch('/api/bosses/:id',auth(true),wrap(async(req,res)=>res.json(await service.configure(req.params.id,req.body,req.actor))));
 app.post('/api/admin/server-open',auth(true),wrap(async(req,res)=>{let time;try{if(typeof req.body.time!=='string'||!/^\d{4}$/.test(req.body.time))throw Error('시간 형식: HHMM (한국시간)');time=parseServerOpenKst(req.body.time);}catch(error){return res.status(400).json({error:error.message});}res.json(await service.serverOpen(time,req.actor));}));
 app.post('/api/admin/reset',auth(true),wrap(async(req,res)=>{if(req.body.confirm!=='RESET')return res.status(400).json({error:'confirm=RESET 확인 필요'});await service.reset(req.actor);res.json({ok:true});}));
 app.post('/api/admin/undo',auth(true),wrap(async(req,res)=>res.json(await service.undo(Number(req.body.eventId),req.actor))));
 app.get('/api/admin/backup',auth(true),wrap(async(_,res)=>{const s=await service.read();res.attachment(`boss-backup-${new Date().toISOString().slice(0,10)}.json`).json(s);}));
 app.get('/api/admin/backups',auth(true),wrap(async(_,res)=>res.json(await service.store.backups())));
 app.post('/api/admin/restore',auth(true),wrap(async(req,res)=>{if(req.body.confirm!=='RESTORE')return res.status(400).json({error:'confirm=RESTORE 확인 필요'});const raw=req.body.backupId?await service.store.backupById(String(req.body.backupId)):req.body.snapshot;if(!raw)return res.status(404).json({error:'백업 없음'});await service.restore(raw,req.actor);res.json({ok:true});}));
 app.post('/api/admin/import-legacy',auth(true),wrap(async(req,res)=>{await service.importLegacy(req.body.bosses,req.actor);res.json({ok:true});}));
 app.use(express.static(fileURLToPath(new URL('./public',import.meta.url))));
 app.use((error,req,res,next)=>{if(res.headersSent)return next(error);const status=error.status||500;if(status>=500)console.error('Request failed:',error.code||error.name);res.status(status).json({error:status>=500?'저장소 연결 실패. 저장되지 않았습니다. 다시 시도하세요':error.message});});
 return app;
}
export async function main(){
 for(const key of ['CLAN_TOKEN','ADMIN_TOKEN'])if(!process.env[key]||process.env[key].length<24)throw Error(`${key}: 서로 다른 24자 이상 키를 설정하세요`);
 if(process.env.CLAN_TOKEN===process.env.ADMIN_TOKEN)throw Error('관리자 키와 혈맹 키는 달라야 합니다');
 const store=new Store();await store.init();const service=new Service(store);const bot=await startDiscord(service);
 let busy=false;const timer=setInterval(async()=>{if(busy)return;busy=true;try{await service.tick();}catch{console.error('Scheduler failed; catch-up on next successful request');}finally{busy=false;}},30000);timer.unref();
 const server=createApp(service).listen(process.env.PORT||process.env.SERVER_PORT||3000,()=>console.log('Boss app running'));
 async function stop(){clearInterval(timer);server.close();await bot.stop();await store.close();process.exit(0);}process.on('SIGTERM',stop);process.on('SIGINT',stop);
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Startup failed: check keys, DATABASE_URL, migration data and database connectivity');process.exitCode=1;});
