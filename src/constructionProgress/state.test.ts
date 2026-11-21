import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEngineeringCatalog } from '../engineeringComponents/catalog.ts';
import { assertCompleteProgress, buildProgressRows, progressCounts, progressSummary, selectorMembers } from './state.ts';
import type { ProgressComponentState } from './types.ts';
const item=(id:string,parentId:string,unitId:string|null,type='pier')=>({id,name:id,parentId,unitId,type,typeName:type,visible:true,occlusion:false,geometryRef:{file:'full.glb',node:id,mesh:id}});
const catalog=parseEngineeringCatalog({schema:'jiashan/component-library/2.0',modelRevision:'test',units:'m',geometryFile:'full.glb',groups:[{id:'root',name:'全工程',parentId:null},{id:'bridge',name:'桥梁',parentId:'root'},{id:'track',name:'轨道',parentId:'root'},{id:'reference',name:'参考',parentId:null}],components:[item('a','bridge','A'),item('b','bridge','A'),item('track-a','track','A','track'),item('c','bridge',null)],referenceGeometry:[{id:'guide',name:'轴线',parentId:'reference',mode:'line',visible:true,occlusion:false}]},{assetFingerprint:'a'.repeat(64)});
const values:ProgressComponentState[]=[{componentId:'a',status:'completed',revision:1,source:'event'},{componentId:'b',status:'inProgress',revision:1,source:'event'},{componentId:'track-a',status:'pending',revision:0,source:'default'},{componentId:'c',status:'pending',revision:0,source:'default'}];
test('parent progress derives mixed child states; unit selection includes its track but excludes linked/non-unit and references',()=>{
 const states=new Map(values.map(v=>[v.componentId,v]));
 assert.deepEqual(selectorMembers(catalog,{kind:'unit',id:'A'}),['a','b','track-a']);
 assert.deepEqual(selectorMembers(catalog,{kind:'group',id:'bridge'}),['a','b','c']);
 assert.deepEqual(selectorMembers(catalog,{kind:'all'}),['a','b','track-a','c']);
 const counts=progressCounts(selectorMembers(catalog,{kind:'unit',id:'A'}),states);
 assert.deepEqual(counts,{pending:1,inProgress:1,completed:1,total:3});assert.equal(progressSummary(counts),'部分完成');
 assert.equal(progressSummary(progressCounts(['unknown'],new Map())),'未施工');
 assert.throws(()=>selectorMembers(catalog,{kind:'components',ids:['a','guide']}),/未知构件或参考对象/);
});
test('complete replay rejects missing, duplicate and reference IDs instead of showing an incomplete snapshot',()=>{
 assert.doesNotThrow(()=>assertCompleteProgress(catalog,values));
 assert.throws(()=>assertCompleteProgress(catalog,values.slice(1)),/成员数/);
 assert.throws(()=>assertCompleteProgress(catalog,[values[0],values[0],values[2],values[3]]),/重复/);
 assert.throws(()=>assertCompleteProgress(catalog,[...values.slice(0,3),{...values[3],componentId:'guide'}]),/未知构件/);
 assert.throws(()=>assertCompleteProgress(catalog,[...values.slice(0,3),{...values[3],revision:-1}]),/无效状态/);
});
test('filtered tree retains matching ancestors and mixed multi-selection without touching catalog or source states',()=>{
 const before=JSON.stringify(values), states=new Map(values.map(v=>[v.componentId,v]));
 const result=buildProgressRows(catalog,states,{search:'',unitId:'A',expanded:new Set(['root','bridge','track']),selected:new Set(['a']),activeId:'a'});
 assert.equal(result.rows.find(r=>r.id==='root')?.selected,'mixed');assert.equal(result.rows.find(r=>r.id==='root')?.counts.total,3);
 assert.ok(result.rows.find(r=>r.id==='a')?.active);assert.ok(!result.rows.some(r=>['c','guide','reference'].includes(r.id)));
 const search=buildProgressRows(catalog,states,{search:'track-a',unitId:'',expanded:new Set(),selected:new Set()});
 assert.deepEqual(search.rows.map(r=>r.id),['root','track','track-a']);assert.equal(JSON.stringify(values),before);
});