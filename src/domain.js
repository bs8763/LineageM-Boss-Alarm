import {randomUUID} from 'node:crypto';
import { CATALOG } from './catalog.js';
export const GRACE = 5*60*1000;
export class DomainError extends Error { constructor(message,status=400){super(message);this.status=status;} }
export function initialState(){return {schemaVersion:2,catalogVersion:2,revision:0,bosses:CATALOG.map(b=>({...b,time:null,misses:0,lastAction:null,version:0})),history:[],outbox:[]};}
export function iso(value){
 const m=typeof value==='string'&&value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/);
 if(!m||!Number.isFinite(Date.parse(value)))throw new DomainError('시간대가 포함된 ISO 시간이 필요합니다');
 const [year,month,day,hour,minute,second]=m.slice(1).map(Number),leap=year%4===0&&(year%100!==0||year%400===0),days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 if(month<1||month>12||day<1||day>days[month-1]||hour>23||minute>59||second>59)throw new DomainError('존재하지 않는 날짜·시간');
 return new Date(value).toISOString();
}
export function nextFixed(minutes,after){const day=86400000,kst=after+9*3600000,base=Math.floor(kst/day)*day-9*3600000;return Math.min(...minutes.map(m=>{let t=base+m*60000; if(t<=after)t+=day;return t;}));}
export function nextSpawn(b,after){if(b.fixedKstMinutes.length)return nextFixed(b.fixedKstMinutes,after);if(b.intervalMinutes)return after+b.intervalMinutes*60000;throw new DomainError('리젠 시간 또는 고정 시간을 먼저 설정하세요');}
const BOSS_ALIASES = Object.freeze({'바포':'바포메트','산두':'산적두목','산적':'산적두목','아르':'아르피어','네크맨':'네크로맨서','암대':'암흑대장로','오르':'오르쿠스','감데':'감시자 데몬','리칸':'리칸트','피닉':'피닉스','가스트':'가스트','카스트':'가스트'});
export function findBoss(s,id){const name=typeof id==='string'?id.trim().replace(/\s+/gu,' '):id;const active=s.bosses.filter(b=>!b.deleted);let b=active.find(b=>b.id===name||b.name===name);if(!b&&typeof name==='string'){const mapped=Object.hasOwn(BOSS_ALIASES,name)?BOSS_ALIASES[name]:name;b=active.find(x=>x.name===mapped);if(!b&&name.length>=2){const matches=active.filter(x=>x.name.startsWith(name));if(matches.length===1)b=matches[0];else if(matches.length>1)throw new DomainError('약칭이 여러 보스와 겹칩니다. 이름을 더 길게 입력하세요');}}if(!b)throw new DomainError('보스를 찾을 수 없습니다',404);return b;}
function event(s,b,action,actor,now,details={}){s.revision++;b.version++;const e={id:s.revision,bossId:b.id,bossVersion:b.version,name:b.name,action,actor,at:new Date(now).toISOString(),...details};s.history.push(e);s.history=s.history.slice(-1000);s.outbox.push({...e,bossSnapshot:{id:b.id,name:b.name,mapNumber:b.mapNumber,time:b.time,misses:b.misses,lastAction:b.lastAction,version:b.version},attempts:0});s.outbox=s.outbox.slice(-1000);return e;}
export function advance(s,now=Date.now()){
 if(s.maintenance)return s;
 for(const b of s.bosses){if(b.deleted||b.autoMiss===false||b.id==='boss-21'||!b.time||(!b.intervalMinutes&&!b.fixedKstMinutes.length))continue;
 const due=Date.parse(b.time);if(now<due+GRACE)continue;
 let count=0,next=due;
 if(!b.fixedKstMinutes.length){count=Math.floor((now-due-GRACE)/(b.intervalMinutes*60000))+1;next=due+count*b.intervalMinutes*60000;}
 else { // bounded by number of daily fixed slots; skip whole days first
  const days=Math.max(0,Math.floor((now-GRACE-next)/86400000)-1);next+=days*86400000;count+=days*b.fixedKstMinutes.length;
  while(now>=next+GRACE){next=nextFixed(b.fixedKstMinutes,next);count++;}
 }
 b.time=new Date(next).toISOString();b.misses+=count;b.lastAction='auto-miss';event(s,b,'auto-miss','system',now,{count,previousTime:new Date(due).toISOString(),time:b.time});
 }return s;
}
export function act(s,{id,action,time,expectedVersion,actor='web'},now=Date.now()){
 if(s.maintenance&&['cut','miss','schedule'].includes(action))throw new DomainError('서버 점검 중에는 컷·멍·예약을 저장할 수 없습니다',423);
 const b=findBoss(s,id);if(b.id==='boss-21'&&['cut','miss','schedule'].includes(action))throw new DomainError('네크로맨서는 홀수 시간 안내 전용이며 컷·멍·예약을 사용하지 않습니다');if(expectedVersion!==undefined&&expectedVersion!==b.version)throw new DomainError('다른 사용자가 수정했습니다. 새로고침 후 다시 시도하세요',409);
 const at=time?Date.parse(iso(time)):now;if(at>now+60000&&(action==='cut'||action==='miss'))throw new DomainError('컷·멍은 미래 시간으로 기록할 수 없습니다');
 const previous={time:b.time,misses:b.misses,lastAction:b.lastAction};
 if(action==='schedule'){b.time=iso(time);b.misses=0;}
 else if(action==='cut'){b.time=new Date(nextSpawn(b,at)).toISOString();b.misses=0;}
 else if(action==='miss'){if(!b.time)throw new DomainError('출현 예정 시간을 먼저 등록하세요');b.time=new Date(nextSpawn(b,Date.parse(b.time))).toISOString();b.misses++;}
 else if(action==='clear'){b.time=null;b.misses=0;}
 else throw new DomainError('지원하지 않는 동작');
 b.lastAction=action;event(s,b,action,actor,now,{previous,time:b.time,...(action==='cut'?{occurredAt:new Date(at).toISOString()}:{})});return b;
}
function applyConfiguration(b,input){
 if(input.expectedVersion!==undefined&&input.expectedVersion!==b.version)throw new DomainError('다른 사용자가 수정했습니다. 새로고침 후 다시 시도하세요',409);
 for(const key of ['autoMiss','hidden'])if(Object.hasOwn(input,key)&&typeof input[key]!=='boolean')throw new DomainError('자동 멍·숨김 값은 참 또는 거짓이어야 합니다');
 if(b.id==='boss-21'&&(input.intervalMinutes!=null||Array.isArray(input.fixedKstMinutes)&&input.fixedKstMinutes.length))throw new DomainError('네크로맨서는 홀수 시간 안내 전용이며 리젠·고정시간을 설정할 수 없습니다');const map=String(input.mapNumber??b.mapNumber).trim();if(map.length>80)throw new DomainError('맵 번호가 너무 깁니다');
 const rawInterval=Object.hasOwn(input,'intervalMinutes')?input.intervalMinutes:b.intervalMinutes;
 const interval=rawInterval===null?null:Number(rawInterval);
 const fixed=input.fixedKstMinutes??b.fixedKstMinutes;
 if(interval!==null&&(!Number.isInteger(interval)||interval<1||interval>10080))throw new DomainError('리젠은 1~10080분');
 if(!Array.isArray(fixed)||fixed.length>24||fixed.some(x=>!Number.isInteger(x)||x<0||x>=1440)||new Set(fixed).size!==fixed.length)throw new DomainError('고정 시간은 중복 없는 0~1439분 목록');
 if(interval&&fixed.length)throw new DomainError('주기 리젠과 고정 시간 중 하나만 설정하세요');
 b.mapNumber=map;b.intervalMinutes=interval;b.fixedKstMinutes=[...fixed].sort((a,b)=>a-b);b.verified=Object.hasOwn(input,'verified')?input.verified===true:b.verified;b.note=b.verified?'혈맹 관리자 확인':'관리자 확인 필요';if(Object.hasOwn(input,'autoMiss'))b.autoMiss=input.autoMiss;
 if(Object.hasOwn(input,'hidden'))b.hidden=input.hidden;
}
export function configure(s,id,input,actor,now=Date.now()){
 const b=findBoss(s,id);
 const settings=({mapNumber,intervalMinutes,fixedKstMinutes,verified,autoMiss=true,hidden=false})=>({mapNumber,intervalMinutes,fixedKstMinutes,verified,autoMiss,hidden});
 const previousSettings=settings(b);
 applyConfiguration(b,input);
 event(s,b,'configure',actor,now,{previousSettings,settings:settings(b)});
 return b;
}
function customBoss(name,id){
 if(typeof name!=='string'||name.length<1||name.length>40||name!==name.trim().replace(/\s+/gu,' ')||/[\p{Cc}\p{Cf}]/u.test(name))throw new DomainError('보스 이름은 1~40자로 입력하세요');
 return {id,name,mapNumber:'',intervalMinutes:null,fixedKstMinutes:[],oddHourNoticeOnly:false,verified:false,time:null,misses:0,lastAction:null,version:0};
}
export function addBoss(s,input,actor,now=Date.now()){
 const name=typeof input.name==='string'?input.name.trim().replace(/\s+/gu,' '):input.name;
 if(s.bosses.length>=256)throw new DomainError('저장 가능한 보스 수를 초과했습니다');
 if(s.bosses.some(b=>!b.deleted&&b.name===name)||CATALOG.some(b=>b.name===name)||Object.hasOwn(BOSS_ALIASES,name))throw new DomainError('이미 등록된 보스 이름 또는 약칭입니다',409);
 const b=customBoss(name,'custom-'+randomUUID());
 applyConfiguration(b,input);
 s.bosses.push(b);
 event(s,b,'add',actor,now);
 return b;
}
export function deleteBoss(s,id,expectedVersion,actor,now=Date.now()){
 const b=findBoss(s,id);
 if(expectedVersion!==undefined&&expectedVersion!==b.version)throw new DomainError('다른 사용자가 수정했습니다. 새로고침 후 다시 시도하세요',409);
 b.deleted=true;
 event(s,b,'delete',actor,now);
 return b;
}
export function setMaintenance(s,enabled,actor,now=Date.now()){
 if(typeof enabled!=='boolean')throw new DomainError('점검 상태는 참 또는 거짓이어야 합니다');
 if(Boolean(s.maintenance)!==enabled){
  s.maintenance=enabled;
  if(enabled)for(const e of s.outbox)if(!e.sentAt&&String(e.id).startsWith('alarm-'))e.sentAt='superseded';
  s.history.push({id:++s.revision,action:'maintenance',actor,enabled,at:new Date(now).toISOString()});
  s.history=s.history.slice(-1000);
 }
 return {maintenance:enabled,revision:s.revision};
}
export function reset(s,actor,now=Date.now()){for(const b of s.bosses){if(b.deleted)continue;b.time=null;b.misses=0;b.lastAction='reset';event(s,b,'reset',actor,now);}return s;}
// IDs are stable. A spelling correction retains schedules; replacing a different boss
// archives its old entry and starts an unconfigured schedule rather than relabeling it.
function normalizeCatalog(s){
 const changes=[];
 for(const b of s.bosses){
  if(b.id==='boss-27'&&b.name==='카스트'){
   const previous=structuredClone(b);b.name='가스트';changes.push({boss:b,previous,replaced:false});
  }else if(b.id==='boss-21'&&b.name==='베리스'){
   const previous=structuredClone(b),base=CATALOG.find(x=>x.id===b.id);
   Object.assign(b,structuredClone(base),{time:null,misses:0,lastAction:'catalog-replaced'});
   changes.push({boss:b,previous,replaced:true});
  }
 }
 s.catalogVersion=2;return changes;
}
export function upgradeCatalog(s,now=Date.now()){
 if(!s||s.schemaVersion!==2||!Array.isArray(s.bosses)||s.bosses.length<CATALOG.length||s.bosses.length>256)throw new DomainError('저장 데이터 형식 오류');
 const changes=normalizeCatalog(s);
 for(const {boss,previous,replaced} of changes){
  if(replaced){s.outbox=s.outbox.filter(e=>e.bossId!==boss.id);s.alarmKeys=(s.alarmKeys||[]).filter(k=>!k.startsWith(`alarm-${boss.id}-`));}
  else for(const e of s.outbox)if(e.bossId===boss.id&&e.name===previous.name)e.name=boss.name;
  event(s,boss,'catalog-correction','system',now,{previousCatalog:previous,replaced});
 }
 return changes.length;
}
export function validateSnapshot(raw){
 if(!raw||raw.schemaVersion!==2||!Array.isArray(raw.bosses)||raw.bosses.length<CATALOG.length||raw.bosses.length>256)throw new DomainError('기본 31종 보스가 포함된 v2 백업이 필요합니다');
 if(raw.bosses.some(b=>!b||typeof b!=='object'||typeof b.id!=='string'))throw new DomainError('보스 ID·이름 오류');
 const normalized=structuredClone(raw);normalizeCatalog(normalized);
 const result=initialState(),ids=new Set(),activeNames=new Set();
 result.bosses=normalized.bosses.map(x=>{
  const base=CATALOG.find(b=>b.id===x.id);
  if(ids.has(x.id)||(base?x.name!==base.name:!/^custom-[0-9a-f-]{36}$/.test(x.id)||CATALOG.some(b=>b.name===x.name)||Object.hasOwn(BOSS_ALIASES,x.name)))throw new DomainError('보스 ID·이름 오류');
  ids.add(x.id);
  if(!x.deleted){
   if(activeNames.has(x.name))throw new DomainError('보스 이름이 중복되었습니다');
   activeNames.add(x.name);
  }
  if(Object.hasOwn(x,'deleted')&&typeof x.deleted!=='boolean')throw new DomainError('삭제 상태 오류');
  if(!Number.isSafeInteger(x.misses)||x.misses<0)throw new DomainError('멍 횟수 오류');
  const boss=base?{...base,version:0}:customBoss(x.name,x.id);
  const {expectedVersion,...settings}=x;
  applyConfiguration(boss,settings);
  return {...boss,time:x.time===null?null:iso(x.time),misses:x.misses,lastAction:'restore',version:0,deleted:x.deleted===true};
 });
 if(CATALOG.some(b=>!ids.has(b.id)))throw new DomainError('기본 보스가 백업에 없습니다');
 return result;
}
export function restore(s,raw,actor,now=Date.now()){
 const clean=validateSnapshot(raw);
 const oldById=new Map(s.bosses.map(b=>[b.id,b]));
const restored=clean.bosses.map(b=>({...b,version:oldById.get(b.id)?.version??0}));
 const included=new Set(restored.map(b=>b.id));
 const archived=s.bosses.filter(b=>!included.has(b.id)).map(b=>({...b,deleted:true}));
 if(restored.length+archived.length>256)throw new DomainError('저장 가능한 보스 수를 초과했습니다');
 s.bosses=[...restored,...archived];
 for(const b of s.bosses)event(s,b,'restore',actor,now);
 return s;
}
export function migrateLegacy(rows){const s=initialState();if(!Array.isArray(rows))throw new DomainError('기존 보스 배열 필요');for(const row of rows){const b=s.bosses.find(b=>b.name===(row.name==='카스트'?'가스트':row.name));if(!b)throw new DomainError(`기준표에 없는 기존 보스: ${String(row.name).slice(0,60)} (원본을 보존하고 관리자 매핑 필요)`);b.time=iso(row.time);}return s;}
export function undo(s,eventId,actor,now=Date.now()){const e=s.history.find(e=>e.id===eventId);if(e?.action==='server-open')return undoServerOpen(s,e,actor,now);if(!e?.previous)throw new DomainError('복구 가능한 컷·멍·등록 기록을 선택하세요');const b=findBoss(s,e.bossId);if(e.name!==b.name&&!(e.name==='카스트'&&b.name==='가스트'))throw new DomainError('보스표가 변경된 기록은 바로 복구할 수 없습니다. 원본 백업을 확인하세요',409);const later=e.bossVersion!==undefined?b.version!==e.bossVersion:s.history.some(x=>x.id>e.id&&(x.bossId===b.id||x.updated?.some(item=>item.id===b.id)||x.affectedBossIds?.includes(b.id)));if(later)throw new DomainError('후속 기록이 있어 바로 복구할 수 없습니다. 백업을 확인하세요',409);Object.assign(b,e.previous);e.undoneAt=new Date(now).toISOString();e.undoEventId=event(s,b,'undo',actor,now,{restoredEvent:e.id}).id;return b;}

export function serverOpenPlan(s,openTime,now=Date.now()){
 const opened=Date.parse(iso(openTime));
 if(opened>now+60000)throw new DomainError('서버오픈 시간은 미래일 수 없습니다');
 const updated=s.bosses.filter(b=>!b.deleted&&b.id!=='boss-21'&&!b.fixedKstMinutes?.length&&b.intervalMinutes).map(b=>({
  id:b.id,name:b.name,previousTime:b.time,time:new Date(opened+b.intervalMinutes*60000).toISOString()
 }));
 if(!updated.length)throw new DomainError('변경할 일반 보스가 없습니다');
 return {openTime:new Date(opened).toISOString(),updated};
}
export function serverOpen(s,openTime,actor,now=Date.now()){
 const plan=serverOpenPlan(s,openTime,now);
 const prior=s.history.find(e=>e.action==='server-open'&&e.openTime===plan.openTime&&!e.undoneAt);
 if(prior)return {eventId:prior.id,openTime:plan.openTime,updated:prior.updated,duplicate:true};
 const affected=new Set(plan.updated.map(b=>b.id));
 const previous=s.bosses.filter(b=>affected.has(b.id)).map(b=>({
  id:b.id,time:b.time,misses:b.misses,lastAction:b.lastAction,version:b.version
 }));
 const previousAlarmKeys=(s.alarmKeys||[]).filter(k=>[...affected].some(id=>k.startsWith('alarm-'+id+'-')));
 const supersededAlarmIds=[];
 for(const e of s.outbox){
  if(!e.sentAt&&affected.has(e.bossId)&&String(e.id).startsWith('alarm-')){
   e.sentAt='superseded';supersededAlarmIds.push(e.id);
  }
 }
 s.alarmKeys=(s.alarmKeys||[]).filter(k=>![...affected].some(id=>k.startsWith('alarm-'+id+'-')));
 for(const change of plan.updated){
  const b=findBoss(s,change.id);b.time=change.time;b.misses=0;b.lastAction='server-open';b.version++;
 }
 s.revision++;
 const eventId=s.revision;
 s.history.push({id:eventId,action:'server-open',actor,at:new Date(now).toISOString(),
  openTime:plan.openTime,previous,updated:plan.updated,previousAlarmKeys,supersededAlarmIds});
 s.history=s.history.slice(-1000);
 return {...plan,eventId,duplicate:false};
}
function undoServerOpen(s,e,actor,now){
 if(e.undoneAt)throw new DomainError('이미 되돌린 서버오픈 기록입니다',409);
 for(const previous of e.previous){
  const b=findBoss(s,previous.id);
  if(b.version!==previous.version+1||s.history.some(x=>x.id>e.id&&x.bossId===b.id))
   throw new DomainError('후속 보스 변경이 있어 서버오픈을 되돌릴 수 없습니다. 백업을 확인하세요',409);
 }
 const affected=new Set(e.previous.map(b=>b.id));
 for(const previous of e.previous){
  const b=findBoss(s,previous.id);
  b.time=previous.time;b.misses=previous.misses;b.lastAction=previous.lastAction;b.version++;
 }
 for(const pending of s.outbox){
  if(!affected.has(pending.bossId)||!String(pending.id).startsWith('alarm-'))continue;
  if(e.supersededAlarmIds.includes(pending.id)&&pending.sentAt==='superseded'){
   if(now-Date.parse(pending.at)<=90000)delete pending.sentAt;
  }else if(!pending.sentAt&&e.updated.some(b=>b.id===pending.bossId&&b.time===pending.time)){
   pending.sentAt='superseded';
  }
 }
 s.alarmKeys=(s.alarmKeys||[]).filter(k=>![...affected].some(id=>k.startsWith('alarm-'+id+'-')));
 s.alarmKeys.push(...e.previousAlarmKeys);
 s.alarmKeys=s.alarmKeys.slice(-1000);
 s.revision++;
 e.undoneAt=new Date(now).toISOString();e.undoEventId=s.revision;
 s.history.push({id:s.revision,action:'server-open-undo',actor,at:e.undoneAt,restoredEvent:e.id,
  affectedBossIds:[...affected]});
 s.history=s.history.slice(-1000);
 return {restoredEvent:e.id,restoredBosses:affected.size};
}
