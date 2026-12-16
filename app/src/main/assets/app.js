const $=id=>document.getElementById(id);let key='',isAdmin=false,persistentStorage=null,bosses=[],inflight=false,pendingLoad=false,pendingForce=false,loadWaiters=[],mutation=false,view='all';
let nativePort = null;
let clockSample = null;
let boardServerTime = null;
let maintenance = false;
let actorName = '';
try { actorName = localStorage.getItem('boss-actor') || ''; } catch {}
function serverNow() {
 return clockSample ? clockSample.time + performance.now() - clockSample.received : Date.now();
}
function say(message){$('status').textContent=(key&&persistentStorage===false?'주의: 개발용 로컬 저장 모드 · DB 영구 저장 미확인 · ':'')+message;}
async function api(path, options={}) {
 const requestKey = key;
 const response = await fetch(path, {...options, headers:{
  'Content-Type':'application/json',
  Authorization:`Bearer ${requestKey}`,
  ...(actorName ? {'X-Boss-Actor':encodeURIComponent(actorName)} : {}),
  ...options.headers
 }, signal:AbortSignal.timeout(90000)});
 if (response.status === 401 && path !== '/api/session' && key && key === requestKey) {
  endSession('접속이 만료되었습니다. 비밀번호를 다시 입력하세요.');
 }
 if (!response.ok) {
  const body = await response.json().catch(() => ({error:`서버 응답 ${response.status}`}));
  const error = Error(body.error);
  error.status = response.status;
  throw error;
 }
 return response;
}
const json=async(path,options)=>(await api(path,options)).json();
const post=(path,body)=>json(path,{method:'POST',body:JSON.stringify(body)});
function node(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;}
function button(label,handler,cls){const b=node('button',label,cls);b.type='button';b.onclick=()=>perform(handler);return b;}
async function perform(fn){if(mutation)return;mutation=true;document.querySelectorAll('button').forEach(b=>b.disabled=true);try{const changed=await fn();if(changed!==false){const refreshed=await load(true);if(refreshed!==true&&key)say('변경 요청은 서버에서 처리되었지만 최신 현황을 불러오지 못했습니다. 중복 입력하지 말고 새로고침하세요.');}}catch(e){if(e.status===401)return;else if(e.status===409){const refreshed=await load(true);say(refreshed?`다른 혈맹원이 먼저 변경했습니다. 최신 현황을 불러왔으니 다시 확인하세요. (${e.message})`:`다른 혈맹원이 먼저 변경했습니다. 최신 현황 동기화에 실패했으니 연결을 확인하고 새로고침하세요. (${e.message})`);}else if(!e.status||e.status>=500){say('변경 결과를 확인하지 못했습니다. 중복 입력하지 말고 새로고침하여 서버 현황을 확인하세요. ('+e.message+')');}else say(e.message);}finally{mutation=false;document.querySelectorAll('button').forEach(b=>b.disabled=false);}}
function date(time){if(!time)return '시간 미등록';const parsed=new Date(time);return Number.isFinite(parsed.getTime())?parsed.toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}):'시간 확인 필요';}
function kstInput(time){const parsed=time?Date.parse(time):serverNow();const timestamp=Number.isFinite(parsed)?parsed:serverNow();return new Date(timestamp+9*3600000).toISOString().slice(0,16);}
function validKstLocal(value){if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return false;const [y,mo,d,h,mi]=value.match(/\d+/g).map(Number);if(y<100||y>9999||mo<1||mo>12||h>23||mi>59)return false;return d>=1&&d<=new Date(Date.UTC(y,mo,0)).getUTCDate();}
function input(label,value,type='text'){const l=node('label',label),i=node('input');i.type=type;i.value=value;l.append(i);return [l,i];}
const SEARCH_ALIASES=Object.freeze({'바포':'바포메트','산두':'산적두목','산적':'산적두목','아르':'아르피어','네크맨':'네크로맨서','암대':'암흑대장로','오르':'오르쿠스','감데':'감시자 데몬','리칸':'리칸트','피닉':'피닉스','카스트':'가스트'});
let recentBossActions=new Map();
async function exportHistoryCsv() {
 if (!key) return;
 try {
  const response = await api('/api/history.csv');
  if (nativePort) {
   // Preserve the server's UTF-8 BOM for spreadsheet apps.
   const csv = new TextDecoder('utf-8', {ignoreBOM:true}).decode(await response.arrayBuffer());
   nativePort.postMessage(JSON.stringify({action:'exportCsv', csv}));
   return;
  }
  download(await response.blob(), 'boss-history-'+kstInput(null).slice(0,10)+'.csv');
 } catch (error) { say(error.message); }
}
function download(blob, filename) {
 const url = URL.createObjectURL(blob);
 const link = node('a');
 link.href = url;
 link.download = filename;
 document.body.append(link);
 link.click();
 link.remove();
 setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// Only the regular list order uses the missed spawn. Alarms and filters use b.time.
function bossTime(b){
 const time=Date.parse(b.time);
 return Number.isFinite(time)?time:Infinity;
}
function displayTime(b,now){
 const next=bossTime(b);
 if(b.lastAction!=='auto-miss'||!b.intervalMinutes||b.fixedKstMinutes?.length||b.name==='네크로맨서')return next;
 const due=next-b.intervalMinutes*60000;
 return now>=due && now<due+600000 ? due : next;
}
let regularRows=[];
function updateOrder(now){
 const list=$('list');
 if(!regularRows.some(row=>row.time!==displayTime(row.boss,now)))return;
 for(const row of regularRows)row.time=displayTime(row.boss,now);
 regularRows.sort((a,b)=>a.time-b.time);
 // Move only out-of-order nodes, preserving the existing controls.
 for(let i=regularRows.length-1;i>=0;i--){
  const card=regularRows[i].card;
  const next=regularRows[i+1]?.card||null;
  if(card.nextElementSibling!==next)list.insertBefore(card,next);
 }
}
function render(){const filter=$('search').value.trim();const normalizedFilter=SEARCH_ALIASES[filter]||filter;const searchTerms=filter?[...new Set([normalizedFilter,...Object.entries(SEARCH_ALIASES).filter(([alias,name])=>alias.includes(filter)||name.includes(filter)).map(([,name])=>name)])]:[];$('list').replaceChildren();$('fixedList').replaceChildren();const now=serverNow();regularRows=[];const visible=bosses.filter(b=>!b.hidden).sort((a,b)=>displayTime(a,now)-displayTime(b,now)).filter(b=>!searchTerms.length||searchTerms.some(term=>`${b.name} ${b.mapNumber}`.includes(term))).filter(b=>view==='all'||(view==='favorites'&&favorites.has(b.id))||(view==='ready'&&bossTime(b)<=now)||(view==='soon'&&bossTime(b)>now&&bossTime(b)<=now+3600000)||(view==='unscheduled'&&!Number.isFinite(bossTime(b))));for(const b of visible){
 const card=node('article',undefined,'boss'),top=node('div',undefined,'top');const noticeOnly=b.name==='네크로맨서';
 top.append(node('h2',b.name),node('span',noticeOnly?'홀수 시간 출현 안내':!b.time?'시간 미등록':Date.parse(b.time)<=serverNow()?'출현 확인 중':'출현 대기','badge'));
 const next=bosses.filter(x=>!x.hidden&&x.name!=='네크로맨서'&&bossTime(x)>now&&Number.isFinite(bossTime(x))).sort((a,c)=>bossTime(a)-bossTime(c))[0];if(b===next)top.append(node('span','다음 출현','badge'));const star=node('button',favorites.has(b.id)?'★':'☆','secondary');star.type='button';star.setAttribute('aria-label',b.name+' 즐겨찾기');star.onclick=()=>{if(mutation||editingBossDetails())return;if(favorites.has(b.id))favorites.delete(b.id);else favorites.add(b.id);try{localStorage.setItem('boss-favorites',JSON.stringify([...favorites]));}catch{}render();};top.append(star);const when=node('div',undefined,'countdown');when.dataset.time=b.time||'';when.dataset.autoMiss=(b.autoMiss!==false&&(Boolean(b.intervalMinutes)||(Array.isArray(b.fixedKstMinutes)&&b.fixedKstMinutes.length>0)))?'true':'false';
 card.append(top,node('p',`맵 ${b.mapNumber||'미확정'} · ${(b.name==='네크로맨서'&&!b.fixedKstMinutes.length)?'홀수 시간(01·03·05·07·09·11·13·15·17·19·21·23시) 출현 · 멍 없음':b.fixedKstMinutes.length?'고정 '+b.fixedKstMinutes.map(m=>`${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`).join(', '):b.intervalMinutes?b.intervalMinutes+'분 리젠':'리젠 미확정'}${noticeOnly?'':` · 멍 ${b.misses}회`}`),...(noticeOnly?[]:[when,node('p',date(b.time))]));
 if(!noticeOnly){const cut=recentBossActions.get(b.id+':cut')||recentBossActions.get(b.name+':cut'),miss=recentBossActions.get(b.id+':miss')||recentBossActions.get(b.name+':miss');card.append(node('p','최근 컷: '+(cut?date(cut.occurredAt||cut.at):'기록 없음')+' · 최근 멍: '+(miss?date(miss.at):'기록 없음'),'hint'));}
 const actions=node('div',undefined,'actions'),[label,time]=input('컷 / 예약 시각 (한국시간)',kstInput(null),'datetime-local');
 let timeEdited=false;time.addEventListener('input',()=>{timeEdited=true;time.dataset.userEdited='true';});
 const act=async(action,withTime=false)=>{const selectedTime=withTime?(!timeEdited?kstInput(null):time.value):'';if(withTime&&(!validKstLocal(selectedTime)))throw Error('올바른 한국시간을 선택하세요');const result=await post(`/api/bosses/${b.id}/action`,{action,expectedVersion:b.version,...(withTime?{time:new Date(selectedTime+':00+09:00').toISOString()}:{})});say(`${result.name} ${action==='cut'?'컷':action==='miss'?'멍':'예약'} 저장 완료 · 다음 출현 ${date(result.time)} · 멍 ${result.misses}회 · 디스코드 알림은 서버 전송 상태에 따라 반영`);};
 actions.append(button('컷',()=>act('cut',true)),button('멍',async()=>{if(!confirm(`${b.name} 멍 처리 후 다음 주기로 넘길까요?`))return false;await act('miss');},'secondary'));
 const detail=node('details'),summary=node('summary','시간 예약·수정');detail.append(summary,button('이 시간에 출현 예약',()=>act('schedule',true),'secondary'));
 if(!noticeOnly)card.append(label,actions,detail);
 if(isAdmin && !noticeOnly) {
  const settings = bossSettings(b);
  settings.append(button('설정 저장', () => json(`/api/bosses/${encodeURIComponent(b.id)}`, {
   method:'PATCH', body:JSON.stringify({...settings.read(), expectedVersion:b.version, verified:true})
  }), 'secondary'));
  settings.append(button('이 보스 초기화', async () => {
   if (!confirm(b.name+'의 시간과 멍을 초기화할까요?')) return false;
   await json(`/api/bosses/${encodeURIComponent(b.id)}`, {method:'DELETE', body:JSON.stringify({expectedVersion:b.version})});
  }, 'danger'));
  card.append(settings);
 }

 if(noticeOnly||b.fixedKstMinutes?.length)$('fixedList').append(card);
 else {regularRows.push({boss:b,card,time:displayTime(b,now)});$('list').append(card);}
 }if(!$('list').childElementCount)$('list').append(node('p','표시할 일반 보스가 없습니다.','hint'));if(!$('fixedList').childElementCount)$('fixedList').append(node('p','표시할 고정 보스가 없습니다.','hint'));$('regularSection').hidden=false;$('fixedSection').hidden=false;tick();}
function tick(){updateOrder(serverNow());for(const e of document.querySelectorAll('[data-time]')){if(!e.dataset.time){e.textContent='미등록';continue;}const target=Date.parse(e.dataset.time);if(!Number.isFinite(target)){e.textContent='시간 확인 필요';continue;}const remainingMs=target-serverNow();e.style.color=remainingMs>0&&remainingMs<=60000?'#ff7777':remainingMs>0&&remainingMs<=300000?'#ffad66':remainingMs>0&&remainingMs<=600000?'#e6c58b':'';if(remainingMs<=0){if(e.dataset.autoMiss!=='true'){e.textContent='출현 확인 중 · 자동 멍 대상 아님';continue;}const elapsedMs=-remainingMs;const untilMiss=Math.max(0,Math.ceil((300000-elapsedMs)/1000));e.textContent=elapsedMs>=300000?`출현 후 ${Math.floor(elapsedMs/60000)}분 경과 · 5분 자동 멍 처리 확인 중`:`출현 확인 중 · 자동 멍까지 ${Math.floor(untilMiss/60)}분 ${String(untilMiss%60).padStart(2,'0')}초`;}else{const sec=Math.ceil(remainingMs/1000);e.textContent=`${Math.floor(sec/3600)}시간 ${Math.floor(sec%3600/60)}분 ${sec%60}초 후`;}}}
async function load(force=false){if(!key)return;if(inflight){pendingLoad=true;pendingForce ||= force;return new Promise(resolve=>loadWaiters.push(resolve));}const sessionKey=key;inflight=true;try{const response=await api('/api/bosses');const nextBosses=await response.json();if(key!==sessionKey)return;applyBoardHeaders(response);syncNativeAlarms(nextBosses);let history=[];let historyError=null;try{history=await json('/api/history');}catch(error){historyError=error;}if(key!==sessionKey)return;if(!force&&!mutation&&editingBossDetails()){say('입력 중인 컷 시각·예약·관리자 설정을 보호하기 위해 화면 갱신을 보류했습니다.');return;}bosses=nextBosses;renderBulkSettings();if(!historyError){recentBossActions=new Map();for(const h of history){if(h.undoneAt||!['cut','miss','auto-miss'].includes(h.action)||!h.name)continue;const k=(h.bossId||h.name)+':'+(h.action==='auto-miss'?'miss':h.action);if(!recentBossActions.has(k)||Date.parse(h.at)>Date.parse(recentBossActions.get(k).at))recentBossActions.set(k,h);}}render();renderAlertBosses();updateAccessPanel();const opening=history.find(h=>h.action==='server-open'&&!h.undoneAt);openingStatus.textContent=opening?'최근 서버오픈 입력 기록: '+date(opening.openTime || opening.at):'최근 서버오픈 입력 기록: 확인 가능한 이력 없음';$('history').replaceChildren();if(historyError)$('history').append(node('p','기록을 불러오지 못했습니다. 보스 현황은 계속 표시됩니다.','hint'));for(const h of history.slice(0,60)){const row=node('div',`#${h.id} ${h.name||(h.action==='server-open'?'서버오픈':h.action==='server-open-undo'?'서버오픈 복구':'전체')} · ${h.action==='auto-miss'?'자동 멍':h.action}${h.count?' '+h.count+'회':''} · ${date(h.at)}${h.actor?' · 입력: '+h.actor:''}`,'record');if(isAdmin&&h.previous&&!h.undoneAt)row.append(button('기록 복구',async()=>{if(!confirm('해당 변경 직전 상태로 복구할까요?'))return false;await post('/api/admin/undo',{eventId:h.id});},'secondary'));$('history').append(row);}$('summary').textContent=`전체 ${bosses.filter(b=>!b.hidden).length}종 · 예정 ${bosses.filter(b=>!b.hidden&&b.time).length}종 · 출현 확인 ${bosses.filter(b=>!b.hidden&&b.time&&Date.parse(b.time)<=serverNow()).length}종`;say(`${historyError?'보스 현황 동기화 완료 · 기록 조회 오류':'동기화 완료'} · ${date(serverNow())}`);return true;}catch(e){if(key===sessionKey)say(`연결 대기 / 오류: ${e.message} · 절전 해제 후 새로고침하세요`);return false;}finally{inflight=false;if(pendingLoad){const forceQueued=pendingForce;pendingLoad=false;pendingForce=false;const waiters=loadWaiters.splice(0);if(key)void load(forceQueued).then(result=>waiters.forEach(resolve=>resolve(result===true)),()=>waiters.forEach(resolve=>resolve(false)));else waiters.forEach(resolve=>resolve(false));}}}
let connecting = false;
function applySession(session) {
 isAdmin = session.admin;
 persistentStorage = session.persistent;
 maintenance = session.maintenance === true;
 sampleClock(session.serverTime);
 $('admin').hidden = !isAdmin;
 serverOpenShortcut.hidden = !isAdmin;
 updateServerOpenDate();
 $('passwordSettings').hidden = !isAdmin || session.passwordRotation !== true;
 showMaintenance();
 versionInfo.textContent = [nativeVersion && 'Android '+nativeVersion, session.version && '서버 '+session.version].filter(Boolean).join(' · ');
 updateAccessPanel();
}
function sampleClock(serverTime) {
 const time = Date.parse(serverTime);
 if (Number.isFinite(time)) clockSample = {time, received:performance.now()};
}
function showMaintenance() {
 $('maintenanceStatus').hidden = !maintenance;
 maintenanceToggle.checked = maintenance;
}
function applyBoardHeaders(response) {
 boardServerTime = response.headers.get('X-Boss-Server-Time');
 sampleClock(boardServerTime);
 const status = response.headers.get('X-Boss-Maintenance');
 if (status !== null) maintenance = status === 'true';
 showMaintenance();
}
async function connect(credential, remembered=false) {
 if (connecting || key) return;
 if (!credential) { say('혈맹 비밀번호를 입력하세요.'); return; }
 connecting = true;
 $('connect').disabled = true;
 key = credential;
 try {
  let session;
  if (remembered) session = await json('/api/session');
  else {
   try { session = await post('/api/session', {}); }
   catch (error) {
    if (error.status !== 404 && error.status !== 405) throw error;
    session = await json('/api/session');
   }
  }
  if (key !== credential) return;
  if (session.token) {
   key = session.token;
   nativePort?.postMessage(JSON.stringify({action:'save', session:key}));
  }
  applySession(session);
  $('token').value = '';
  $('login').hidden = true;
  $('board').hidden = false;
  document.querySelectorAll('.bottom-nav button').forEach(b => b.classList.toggle('active', b.dataset.jump === 'regularSection'));
  await load(true);
 } catch (error) {
  if (key === credential) key = '';
  if (remembered && error.status === 401) endSession('접속이 만료되었습니다. 비밀번호를 다시 입력하세요.');
  else say(error.message);
 } finally {
  connecting = false;
  $('connect').disabled = false;
 }
}
function endSession(message) {
 key = '';
 clockSample = null;
 boardServerTime = null;
 isAdmin = false;
 persistentStorage = null;
 bosses = [];
 regularRows = [];
 recentBossActions.clear();
 view = 'all';
 $('auditList').replaceChildren();
 bulkEdited.clear();
 bulkRows.replaceChildren();
 bulkPanel.open = false;
 nativePort?.postMessage(JSON.stringify({action:'clear'}));
 $('search').value = '';
 $('summary').textContent = '';
 $('login').hidden = false;
 $('board').hidden = true;
 $('admin').hidden = true;
 serverOpenShortcut.hidden = true;
 serverOpenForm.reset();
 serverOpenResult.textContent = '';
 $('passwordForm').reset();
 $('passwordSettings').open = false;
 $('token').value = '';
 for (const id of ['list','fixedList','history','backupList']) $(id).replaceChildren();
 document.querySelectorAll('.filter-button').forEach(b => b.classList.toggle('selected', b.id === 'filterAll'));
 say(message);
}
$('connect').onclick = () => connect($('token').value.trim());
$('logout').onclick = () => endSession('로그아웃했습니다.');
let nativeVersion = '';
window.addEventListener('message', event => {
 if (event.data !== 'bossalarm-session' || !event.ports[0] || nativePort) return;
 nativePort = event.ports[0];
 $('loginStorage').textContent = 'Android 보안 저장소로 다음 접속부터 자동 로그인합니다.';
 alertPanel.hidden = true;
 nativeAlarmControls.hidden = false;
 nativePort.onmessage = message => {
  let data;
  try { data = JSON.parse(message.data); } catch { return; }
  if (data.alarmStatus) renderNativeAlarmStatus(data.alarmStatus);
  if (typeof data.version === 'string') nativeVersion = data.version;
  if (typeof data.session === 'string' && data.session) void connect(data.session, true);
 };
 nativePort.postMessage(JSON.stringify({action:'read'}));
 nativePort.postMessage(JSON.stringify({action:'alarmStatus'}));
});
$('refresh').onclick=()=>load(true);$('search').oninput=render;
// Allow keyboard-only clan login without retaining the password after logout.
$('token').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();$('connect').click();}});
$('passwordForm').onsubmit = event => {
 event.preventDefault();
 if (!isAdmin || mutation) return;
 const form = event.currentTarget;
 const {role,currentPassword,newPassword,repeatPassword} = Object.fromEntries(new FormData(form));
 if (newPassword !== repeatPassword) {
  say('새 비밀번호 확인이 일치하지 않습니다.');
  return;
 }
 const requestKey = key;
 void perform(async () => {
  try {
   const result = await json('/api/admin/password', {
    method:'PATCH',
    body:JSON.stringify({role,currentPassword,newPassword})
   });
   if (key !== requestKey) return false;
   if (result.reauthenticate) endSession('관리자 비밀번호를 변경했습니다. 새 비밀번호로 로그인하세요.');
   else say('혈맹 비밀번호를 변경했습니다. 기존 혈맹 세션이 만료되었습니다.');
   return false;
  } finally {
   form.reset();
  }
 });
};
$('backup').onclick=()=>perform(async()=>{const response=await api('/api/admin/backup');const blob=await response.blob();if(nativePort){nativePort.postMessage(JSON.stringify({action:'exportBackup',backup:await blob.text()}));return false;}if(window.BossBackup){window.BossBackup.save(await blob.text());return false;}const url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=`boss-backup-${new Date().toISOString().slice(0,10)}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);return false;});
$('restore').onclick=()=>perform(async()=>{const f=$('restoreFile').files[0];if(!f)throw Error('백업 파일을 선택하세요');if(f.size>1500000)throw Error('백업은 1.5MB 이하');const snapshot=JSON.parse(await f.text());if(!confirm('전체 데이터를 이 백업으로 복원할까요?'))return false;await post('/api/admin/restore',{snapshot,confirm:'RESTORE'});});
$('backups').onclick=()=>perform(async()=>{const items=await json('/api/admin/backups');$('backupList').replaceChildren();for(const x of items){const row=node('div',`${x.created_at?date(x.created_at):x.id} · ${x.reason||'자동 백업'}`,'record');row.append(button('복원',async()=>{if(!confirm('선택한 자동 백업으로 복원할까요?'))return false;await post('/api/admin/restore',{backupId:x.id,confirm:'RESTORE'});},'secondary'));$('backupList').append(row);}return false;});
const serverOpenPanel = node('section');
serverOpenPanel.id = 'serverOpenPanel';
const serverOpenForm = node('form');
const serverOpenDate = node('p', '', 'hint');
const serverOpenResult = node('p', '', 'hint');
serverOpenResult.setAttribute('role','status');
const [serverOpenLabel, serverOpenTime] = input('서버오픈 시각 (시·분, 한국시간)', '', 'time');
serverOpenTime.required = true;
serverOpenTime.step = 60;
const serverOpenButton = node('button','서버오픈 적용');
serverOpenButton.type = 'submit';
serverOpenForm.append(serverOpenLabel, serverOpenButton, serverOpenResult);
serverOpenPanel.append(node('h2','서버오픈'), serverOpenDate, serverOpenForm);
const serverOpenShortcut = node('button','관리자 · 서버오픈');
serverOpenShortcut.type = 'button';
serverOpenShortcut.hidden = true;
serverOpenShortcut.onclick = () => {
 serverOpenPanel.scrollIntoView({block:'start'});
};
$('settingsSection').append(serverOpenShortcut);
function updateServerOpenDate() {
 if (!isAdmin) return;
 serverOpenDate.textContent = '적용 날짜 · ' + new Intl.DateTimeFormat('ko-KR', {
  timeZone:'Asia/Seoul', dateStyle:'full'
 }).format(serverNow()) + ' · 일반 보스 일정 재계산, 고정 보스 유지';
}
serverOpenForm.onsubmit = event => {
 event.preventDefault();
 if (!isAdmin || !key || mutation) return;
 const time = serverOpenTime.value;
 if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) return;
 serverOpenResult.textContent = '';
 const requestKey = key;
 void perform(async () => {
  const applied = await post('/api/admin/server-open', {time:time.replace(':','')});
  if (key !== requestKey) return false;
  serverOpenTime.value = '';
  serverOpenResult.textContent = applied.duplicate
   ? `이미 적용된 시각입니다. 기록 #${applied.eventId}`
   : `${date(applied.openTime)} 적용 · 일반 보스 ${applied.updated.length}종 · 기록 #${applied.eventId}`;
 });
};
$('reset').onclick=()=>perform(async()=>{if(prompt('전체 시간·멍을 초기화하려면 RESET 입력')!=='RESET')return false;await post('/api/admin/reset',{confirm:'RESET'});});
setInterval(() => {
 if (!key || document.hidden) return;
 tick();
 if (!nativePort) checkBossAlerts();
 if (isAdmin) updateServerOpenDate();
 $('serverClock').textContent = clockSample ? '서버 시각 · '+date(serverNow()) : '서버 시각 확인 중';
}, 1000);
// Do not discard a clan member's in-progress reservation or admin edits during refresh.
// Pause polling only while a member is actively editing a reservation or admin setting.
// Merely expanding a details panel must not permanently stop clan-board updates.
const dirtyBossDetails=new WeakSet();
document.addEventListener('input',event=>{const detail=event.target.closest?.('.boss details');if(detail)dirtyBossDetails.add(detail);});
function editingBossDetails(){return [...document.querySelectorAll('.boss details[open]')].some(detail=>dirtyBossDetails.has(detail)||detail.contains(document.activeElement)&&['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName))||[...document.querySelectorAll('.boss > label, .boss .actions ~ details, .boss .actions')].some(section=>[...section.querySelectorAll('input')].some(field=>field.dataset.userEdited==='true'||field===document.activeElement));}
setInterval(() => {
 if (document.hidden || mutation || ['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName) || editingBossDetails()) return;
 if (!economyCheckbox.checked || ++pollCount % 4 === 0) void load();
}, 30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&key){tick();if(!mutation&&!editingBossDetails())load();}});

for(const [id,mode] of [['filterAll','all'],['filterReady','ready'],['filterSoon','soon'],['filterUnscheduled','unscheduled']]){const el=$(id);if(el)el.onclick=()=>{view=mode;document.querySelectorAll('.filter-button').forEach(x=>x.classList.toggle('selected',x===el));render();};}

// Bottom navigation is only active after successful clan-key authentication.
for(const navButton of document.querySelectorAll('.bottom-nav [data-jump]'))navButton.addEventListener('click',()=>{const target=$(navButton.dataset.jump);if(!target||target.hidden)return;document.querySelectorAll('.bottom-nav button').forEach(b=>b.classList.toggle('active',b===navButton));target.scrollIntoView({behavior:'smooth',block:'start'});});

const accessPanel=node('p','','hint'),openingStatus=node('p','','hint');$('board').prepend(accessPanel,openingStatus);
function updateAccessPanel(){accessPanel.textContent=(isAdmin?'관리자 접속 중':'혈맹원 접속 중')+' · '+(persistentStorage===true?'DB 저장 모드':persistentStorage===false?'로컬 저장 모드':'DB 상태 미확인');}

let favorites=new Set();try{const saved=JSON.parse(localStorage.getItem('boss-favorites')||'[]');if(Array.isArray(saved))favorites=new Set(saved);}catch{}
const favoriteFilter=node('button','즐겨찾기','filter-button');favoriteFilter.type='button';$('filterAll').parentElement.append(favoriteFilter);favoriteFilter.onclick=()=>{if(mutation||editingBossDetails())return;view='favorites';document.querySelectorAll('.filter-button').forEach(x=>x.classList.toggle('selected',x===favoriteFilter));render();};
window.addEventListener('online',()=>{if(key&&!mutation&&!editingBossDetails())load(true);});window.addEventListener('offline',()=>{if(key)say('네트워크 연결 끊김 · 재연결 대기');});

// Device-local alert preferences; no clan credentials are persisted.
const alertDefaults={enabled:false,offsets:[0],sound:true,vibration:true,quietStart:'',quietEnd:'',disabledBosses:[]};
let alertPrefs={...alertDefaults};try{const saved=JSON.parse(localStorage.getItem('boss-alert-settings-v1')||'null');if(saved&&typeof saved==='object')alertPrefs={...alertDefaults,...saved,offsets:Array.isArray(saved.offsets)?saved.offsets.filter(x=>[0,1,5,10,30].includes(x)):[0],disabledBosses:Array.isArray(saved.disabledBosses)?saved.disabledBosses:[]};}catch{}
const alertSection = node('section');
alertSection.id = 'alertSection';
alertSection.append(node('h2','보스 알림'));
$('settingsSection').before(alertSection);
const nativeAlarmControls = node('div');
nativeAlarmControls.hidden = true;
const nativeAlarmStatus = node('p', '알림 상태 확인 중', 'hint');
nativeAlarmStatus.setAttribute('aria-live','polite');
const nativeNextAlarm = node('p', '', 'hint');
nativeAlarmControls.append(nativeAlarmStatus, nativeNextAlarm);
for (const [action, label] of [
 ['alarmSettings','알림 설정'], ['notificationSettings','알림 권한 설정'],
 ['batterySettings','배터리 최적화 설정'], ['testAlarm','테스트 알림']
]) {
 const control = node('button', label, 'action-link native-alarm-action');
 control.type = 'button';
 control.onclick = () => nativePort?.postMessage(JSON.stringify({action}));
 nativeAlarmControls.append(control);
}
function renderNativeAlarmStatus(state) {
 const permission = !state.permitted ? '거부' : state.channelAllowed ? '허용' : '허용 · 선택한 채널 차단';
 const battery = state.batteryExempt === null ? '확인 불가' : state.batteryExempt ? '제외됨' : '적용 중';
 const exact = state.exact ? '허용' : '미허용 · 알림 지연 가능';
 nativeAlarmStatus.textContent = `전체 알림 ${state.enabled?'ON':'OFF'} · 알림 권한 ${permission} · 배터리 최적화 ${battery} · 정확한 알림 ${exact}`;
 nativeNextAlarm.textContent = state.next
  ? `다음 알림 · ${state.next.name} · ${date(state.next.at)} (한국시간)`
  : '다음 알림 · 예약 없음';
}
alertSection.append(nativeAlarmControls);
const alertPanel = node('details');
alertPanel.open = true;
alertPanel.append(node('summary','브라우저 알림 설정'));
alertSection.append(alertPanel);
function saveAlertPrefs(){try{localStorage.setItem('boss-alert-settings-v1',JSON.stringify(alertPrefs));}catch{say('알림 설정 저장 실패');}}
function alertCheck(parent,label,checked,change){const l=node('label',label),c=node('input');c.type='checkbox';c.checked=checked;c.onchange=()=>{change(c.checked);saveAlertPrefs();};l.prepend(c);parent.append(l);return c;}
alertCheck(alertPanel,'전체 알림 ON/OFF',alertPrefs.enabled,v=>{alertPrefs.enabled=v;});
for(const m of [30,10,5,1,0])alertCheck(alertPanel,m?m+'분 전':'출현 정각',alertPrefs.offsets.includes(m),v=>{alertPrefs.offsets=alertPrefs.offsets.filter(x=>x!==m);if(v)alertPrefs.offsets.push(m);});
alertCheck(alertPanel,'알림음',alertPrefs.sound,v=>alertPrefs.sound=v);
alertCheck(alertPanel,'진동',alertPrefs.vibration,v=>alertPrefs.vibration=v);
for(const [field,label] of [['quietStart','방해금지 시작 (한국시간)'],['quietEnd','방해금지 종료 (한국시간)']]){const [l,i]=input(label,alertPrefs[field],'time');i.onchange=()=>{alertPrefs[field]=i.value;saveAlertPrefs();};alertPanel.append(l);}
const alertBossList=node('div'),alertMessage=node('p','','hint');alertMessage.setAttribute('role','status');alertPanel.append(alertBossList,alertMessage);
function renderAlertBosses(){alertBossList.replaceChildren();for(const b of bosses.filter(b=>!b.hidden))alertCheck(alertBossList,b.name,!alertPrefs.disabledBosses.includes(b.id),v=>{alertPrefs.disabledBosses=alertPrefs.disabledBosses.filter(x=>x!==b.id);if(!v)alertPrefs.disabledBosses.push(b.id);});}
const deliveredAlerts=new Map();
try{const saved=JSON.parse(localStorage.getItem('boss-alert-delivered-v1')||'[]');if(Array.isArray(saved))for(const entry of saved){if(Array.isArray(entry)&&typeof entry[0]==='string'&&Number.isFinite(entry[1])&&entry[1]>Date.now())deliveredAlerts.set(entry[0],entry[1]);}}catch{}
function persistDeliveredAlerts(){try{localStorage.setItem('boss-alert-delivered-v1',JSON.stringify([...deliveredAlerts]));}catch{}}

let alertAudio=null;
alertPanel.addEventListener('click',()=>{try{if(!alertAudio&&window.AudioContext)alertAudio=new AudioContext();if(alertAudio?.state==='suspended')void alertAudio.resume().catch(()=>{});}catch{}});
function checkBossAlerts(){if(!key||maintenance||!alertPrefs.enabled||document.hidden)return;const now=serverNow(),kst=new Date(now+9*3600000),clock=kst.toISOString().slice(11,16),a=alertPrefs.quietStart,z=alertPrefs.quietEnd;if(a&&z&&a!==z&&(a<z?clock>=a&&clock<z:clock>=a||clock<z))return;for(const [id,expires] of deliveredAlerts)if(expires<now)deliveredAlerts.delete(id);for(const b of bosses){if(b.hidden||alertPrefs.disabledBosses.includes(b.id))continue;const necro=b.name==='네크로맨서';const target=necro?(kst.getUTCHours()%2===1?Math.floor(now/3600000)*3600000:NaN):Date.parse(b.time);for(const offset of necro?(alertPrefs.offsets.includes(0)?[0]:[]):alertPrefs.offsets){const due=target-offset*60000,id=b.id+':'+target+':'+offset;if(!Number.isFinite(due)||now<due||now-due>=60000||deliveredAlerts.has(id))continue;deliveredAlerts.set(id,now+86400000);persistDeliveredAlerts();const message=b.name+(offset?' 출현 '+offset+'분 전':' 출현 예정');alertMessage.textContent=message;say(message);if(alertPrefs.vibration)try{navigator.vibrate?.(300);}catch{}if(alertPrefs.sound&&alertAudio?.state==='running')try{const o=alertAudio.createOscillator(),g=alertAudio.createGain();o.frequency.value=880;g.gain.value=0.08;o.connect(g);g.connect(alertAudio.destination);o.start();o.stop(alertAudio.currentTime+0.25);}catch{}}}}

const csvButton=node('button','기록 CSV 내보내기','secondary');csvButton.type='button';csvButton.onclick=exportHistoryCsv;$('history').before(csvButton);


 // In-app help and privacy-safe diagnostic export (no URLs, credentials or boss records).
 const helpPanel=node('details');helpPanel.append(node('summary','사용 설명서'));
 for(const line of ['혈맹 비밀번호로 접속하고 일반·고정 보스 목록을 확인하세요.','컷은 처치 시각, 멍은 미처치, 예약은 다음 출현 시각을 등록합니다. 일반 자동 멍 기준은 출현 후 5분입니다.','네크로맨서는 홀수 정각 알림만 제공합니다.','관리자는 설정의 관리자 · 서버오픈에서 한국시간 시·분을 입력할 수 있습니다.','알림은 기본적으로 꺼져 있습니다. Android에서는 알림 권한을 허용하고 알림 설정에서 켜세요. 웹 알림은 화면이 열려 있을 때 작동합니다.','변경 결과가 불확실하면 중복 입력하지 말고 새로고침하세요.'])helpPanel.append(node('p',line,'hint'));
 const diagnosticButton=node('button','오류 정보 복사','secondary');diagnosticButton.type='button';
 diagnosticButton.onclick=async()=>{const diagnostic=['보스탐 연결 진단',versionInfo.textContent,'시각(KST): '+date(serverNow()),'네트워크: '+(navigator.onLine?'온라인':'오프라인'),'접속: '+(key?'접속 중':'미접속'),'저장: '+(persistentStorage===true?'DB':persistentStorage===false?'로컬':'미확인'),'알림: '+(nativePort?'Android 설정':alertPrefs.enabled?'ON':'OFF')].join('\n');try{await navigator.clipboard.writeText(diagnostic);say('오류 정보 복사 완료');}catch{const field=node('textarea');field.readOnly=true;field.value=diagnostic;helpPanel.open=true;helpPanel.append(field);field.focus();field.select();say('자동 복사 불가 · 선택된 진단 정보를 직접 복사하세요');}};
 helpPanel.append(diagnosticButton);$('settingsSection').append(helpPanel);

// Device display preferences and the name included with subsequent record changes.
const settingsSection = $('settingsSection');
const [actorLabel, actorInput] = input('기록에 표시할 입력자 이름', actorName);
actorInput.maxLength = 40;
actorInput.onchange = () => {
 actorName = actorInput.value.trim().replace(/[\p{Cc}\p{Cf}]/gu, '');
 actorInput.value = actorName;
 savePreference('boss-actor', actorName);
};
const [economyLabel, economyCheckbox] = input('절전 모드 · 화면 갱신을 2분 간격으로', '', 'checkbox');
economyLabel.classList.add('checkbox-label');
economyCheckbox.checked = readPreference('boss-economy') === 'true';
economyCheckbox.onchange = () => savePreference('boss-economy', String(economyCheckbox.checked));
let pollCount = 0;
const fontLabel = node('label', '글자 크기');
const fontSelect = node('select');
for (const [value, label] of [['100','기본'],['115','크게'],['130','아주 크게']]) {
 const option = node('option', label);
 option.value = value;
 fontSelect.append(option);
}
fontSelect.value = ['115','130'].includes(readPreference('boss-font')) ? readPreference('boss-font') : '100';
function applyFont() {
 document.documentElement.dataset.font = fontSelect.value;
}
fontSelect.onchange = () => {
 applyFont();
 savePreference('boss-font', fontSelect.value);
};
fontLabel.append(fontSelect);
applyFont();
const versionInfo = $('versionInfo');
const updateLink = node('a', 'APK 빌드 및 업데이트 확인');
updateLink.href = 'https://github.com/bs8763/LineageM-Boss-Alarm/actions/workflows/build.yml?query=branch%3Afix%2Fandroid-server-open+event%3Aworkflow_dispatch+is%3Asuccess';
settingsSection.append(actorLabel, fontLabel, economyLabel, updateLink);
function readPreference(key) {
 try { return localStorage.getItem(key); } catch { return null; }
}
function savePreference(key, value) {
 try { localStorage.setItem(key, value); } catch { say('기기 설정을 저장하지 못했습니다.'); }
}

const [maintenanceLabel, maintenanceToggle] = input('서버 점검 모드', '', 'checkbox');
maintenanceLabel.classList.add('checkbox-label');
maintenanceToggle.onchange = async () => {
 const enabled = maintenanceToggle.checked;
 if (mutation || !confirm(enabled ? '서버 점검 모드를 시작할까요?' : '서버 점검 모드를 종료할까요?')) {
  maintenanceToggle.checked = maintenance;
  return;
 }
 maintenanceToggle.disabled = true;
 try {
  await perform(() => json('/api/admin/maintenance', {method:'PATCH', body:JSON.stringify({enabled})}));
 } finally {
  maintenanceToggle.checked = maintenance;
  maintenanceToggle.disabled = false;
 }
};
$('admin').prepend(maintenanceLabel);

function fixedMinutes(value) {
 if (!value.trim()) return [];
 return value.split(',').map(part => {
  const time = part.trim();
  if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) {
   const error = Error('고정 시각을 HH:mm 형식으로 입력하세요.');
   error.status = 400;
   throw error;
  }
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
 });
}
function bossSettings(boss={}, title='관리자 보스 설정') {
 const detail = node('details');
 detail.append(node('summary', title));
 const [mapLabel, map] = input('맵 번호', boss.mapNumber ?? '');
 const [intervalLabel, interval] = input('주기 리젠(분, 고정 시간이면 비움)', boss.intervalMinutes ?? '', 'number');
 interval.min = 1;
 const fixedTime = (boss.fixedKstMinutes ?? []).map(minutes => {
  return String(Math.floor(minutes / 60)).padStart(2,'0') + ':' + String(minutes % 60).padStart(2,'0');
 }).join(',');
 const [fixedLabel, fixed] = input('고정 한국시간 (예: 14:00,20:00)', fixedTime);
 const [autoLabel, autoMiss] = input('5분 자동 멍', '', 'checkbox');
 const [hiddenLabel, hidden] = input('현황과 알림에서 숨기기', '', 'checkbox');
 autoLabel.classList.add('checkbox-label');
 hiddenLabel.classList.add('checkbox-label');
 autoMiss.checked = boss.autoMiss !== false;
 hidden.checked = boss.hidden === true;
 detail.append(mapLabel, intervalLabel, fixedLabel, autoLabel, hiddenLabel);
 if (boss.note) detail.append(node('p', boss.note, 'hint'));
 detail.read = () => ({
  mapNumber:map.value.trim(),
  intervalMinutes:interval.value ? Number(interval.value) : null,
  fixedKstMinutes:fixedMinutes(fixed.value),
  autoMiss:autoMiss.checked,
  hidden:hidden.checked
 });
 return detail;
}

const addBoss = bossSettings({}, '보스 추가');
const [nameLabel, bossName] = input('보스 이름', '');
bossName.maxLength = 40;
addBoss.querySelector('summary').after(nameLabel);
addBoss.append(button('보스 추가', async () => {
 await post('/api/admin/bosses', {name:bossName.value.trim(), ...addBoss.read()});
 bossName.value = '';
 addBoss.open = false;
}, 'secondary'));

const bulkPanel = node('details');
bulkPanel.append(node('summary', '보스 일괄 수정'));
const bulkRows = node('div');
const bulkEdited = new Map();
const bulkSave = button('선택한 변경사항 저장', async () => {
 const changes = Array.from(bulkEdited, ([boss, fields]) => ({
  id:boss.id, expectedVersion:boss.version, ...fields.read()
 }));
 if (!changes.length) {
  say('수정할 보스의 설정을 변경하세요.');
  return false;
 }
 await post('/api/admin/bosses/bulk', {changes});
 bulkEdited.clear();
}, 'secondary');
bulkPanel.append(bulkRows, bulkSave);
$('admin').prepend(addBoss, bulkPanel);
bulkPanel.addEventListener('toggle', () => {
 if (bulkPanel.open && !bulkEdited.size) renderBulkSettings();
});
function renderBulkSettings() {
 if (!isAdmin || !bulkPanel.open || bulkEdited.size) return;
 bulkRows.replaceChildren();
 for (const boss of bosses) {
  const fields = bossSettings(boss, boss.name + (boss.hidden ? ' · 숨김' : ''));
  fields.addEventListener('input', () => bulkEdited.set(boss, fields));
  if (boss.name !== '네크로맨서') {
   fields.append(button('보스 삭제', async () => {
    if (!confirm(boss.name+'을 삭제할까요?')) return false;
    await json(`/api/admin/bosses/${encodeURIComponent(boss.id)}`, {
     method:'DELETE', body:JSON.stringify({expectedVersion:boss.version})
    });
    bulkEdited.delete(boss);
   }, 'danger'));
  }
  bulkRows.append(fields);
 }
}
const discardBulk = button('변경 취소', () => {
 bulkEdited.clear();
 renderBulkSettings();
 return false;
}, 'secondary');
bulkPanel.append(discardBulk);

const auditList = node('div');
auditList.id = 'auditList';
const auditPanel = node('details');
auditPanel.append(node('summary','관리자 감사 이력'), button('감사 이력 조회', async () => {
 const events = await json('/api/admin/audit');
 auditList.replaceChildren();
 for (const event of events) {
  auditList.append(node('div', '#' + event.id + ' · ' + date(event.at) + ' · ' +
   event.action + ' · ' + (event.actor || '시스템') + (event.name ? ' · '+event.name : ''), 'record'));
 }
 if (!events.length) auditList.append(node('p','감사 이력이 없습니다.','hint'));
 return false;
}, 'secondary'), auditList);
$('admin').append(auditPanel);
$('admin').prepend(serverOpenPanel);

function syncNativeAlarms(rows) {
 nativePort?.postMessage(JSON.stringify({
  action:'syncAlarms', maintenance, serverTime:boardServerTime,
  bosses:rows.map(boss => ({
   id:boss.id, name:boss.name, time:boss.time,
   hidden:boss.hidden === true, oddHourNoticeOnly:boss.name === '네크로맨서'
  }))
 }));
}
