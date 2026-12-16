import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initialState, advance, act, reset} from '../src/domain.js';

const source=readFileSync('app/src/main/assets/app.js','utf8');
const due=Date.parse('2026-05-01T14:00:00+09:00');
const iso=t=>new Date(t).toISOString();
function board(){
 const s=initialState();
 s.bosses=s.bosses.slice(0,3);
 for(const [i,b] of s.bosses.entries()){
  b.time=iso(due+[0,60000,1200000][i]);
  b.intervalMinutes=60;
 }
 return s;
}
function screen(){
 const cards=[];
 const list={insertBefore(card,next){
  cards.splice(cards.indexOf(card),1);
  cards.splice(next?cards.indexOf(next):cards.length,0,card);
 }};
 const helpers=source.slice(source.indexOf('function bossTime('),source.indexOf('function render(){'));
 const ui=new Function('$',helpers+`
 return {displayTime,updateOrder,load(bosses,now){
  regularRows=bosses.map(boss=>({boss,time:displayTime(boss,now),card:boss.id})).sort((a,b)=>a.time-b.time);
  return regularRows;
 }}`)(()=>list);
 return {...ui,cards,load(bosses,now){
  cards.splice(0,cards.length,...ui.load(structuredClone(bosses),now).map(row=>row.card=({
   id:row.boss.id,get nextElementSibling(){return cards[cards.indexOf(this)+1]||null;}
  })));
 },order:()=>cards.map(c=>c.id)};
}
test('5m server advance, reload at 9:59, independent deadlines and resume',()=>{
 const s=board(), [a,b,c]=s.bosses;
 advance(s,due+299999);
 assert.equal(a.misses,0);
 advance(s,due+300000);
 assert.equal(a.time,iso(due+3600000));
 assert.equal(a.misses,1);
 advance(s,due+360000);
 for(const resume of [false,true]){
  const ui=screen();
  ui.load(s.bosses,due+360000);
  ui.load(s.bosses,due+599000);
  ui.updateOrder(due+599999);
  assert.deepEqual(ui.order(),[a.id,b.id,c.id]);
  if(!resume){
   ui.updateOrder(due+600000);
   assert.deepEqual(ui.order(),[b.id,c.id,a.id]);
  }
  ui.updateOrder(due+660000);
  assert.deepEqual(ui.order(),[c.id,a.id,b.id]);
 }
});
for(const action of ['cut','miss'])test('simultaneous auto misses then remote '+action,()=>{
 const s=board(),[a,b,c]=s.bosses,now=due+300000,ui=screen();
 b.time=a.time;
 advance(s,now);
 ui.load(s.bosses,now);
 assert.deepEqual(ui.order(),[a.id,b.id,c.id]);
 act(s,{id:a.id,action,actor:'other'},now);
 ui.load(s.bosses,now);
 assert.deepEqual(ui.order(),[b.id,c.id,a.id]);
});
test('fixed bosses, opening and reset use current state',()=>{
 const s=board(),b=s.bosses[0],now=due+300000,{displayTime}=screen();
 advance(s,now);
 assert.equal(displayTime({...b,fixedKstMinutes:[60]},now),Date.parse(b.time));
 assert.equal(displayTime({...b,lastAction:'server-open'},now),Date.parse(b.time));
 reset(s,'test',now);
 assert.equal(displayTime(b,now),Infinity);
});
