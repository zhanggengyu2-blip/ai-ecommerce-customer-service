import {test} from 'node:test';
import assert from 'node:assert/strict';
import {orderView} from '../src/features/live/service.ts';
import {createApi,allPages,ApiError} from '../src/features/live/api.ts';
test('mock order facts retain exception status and visible simulation marking',()=>{
 const view=orderView({id:9,external_order_id:'demo-delay',product_name:'衬衫',amount:'129.00',delayed:true,status:'PENDING_SHIPMENT',shipment_status:'NOT_SHIPPED',created_at:'2026-10-29T10:00:00Z',tracking:[]});
 assert.equal(view.number,'demo-delay');assert.equal(view.isMock,true);assert.equal(view.status,'超时未发货');
 assert.equal(view.carrier,'尚未发货');assert.equal(view.address,'演示数据不包含个人地址');
});
test('authorized API pagination keeps store selection on every page',async()=>{
 const original=globalThis.fetch;const seen=[];
 globalThis.fetch=async(path,options)=>{seen.push({path,options});return new Response(JSON.stringify({items:seen.length===1?Array(100).fill({id:1}):[{id:2}],total:101}));};
 try{const items=await allPages(createApi(()=> 'staff-session'),'/api/agent/tickets?store_id=4');assert.equal(items.length,101);assert.ok(seen.every(r=>r.path.includes('store_id=4')));assert.equal(seen[1].options.headers.Authorization,'Bearer staff-session');}finally{globalThis.fetch=original;}
});
test('authorization failures surface server message without silently switching stores',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify({detail:{code:'STORE_NOT_FOUND',message:'店铺不存在或未授权'}}),{status:404});};
 try{await assert.rejects(()=>createApi(()=> 'session')('/api/agent/tickets?store_id=99'),e=>e instanceof ApiError&&e.status===404&&e.message==='店铺不存在或未授权');assert.equal(calls,1);}finally{globalThis.fetch=original;}
});
