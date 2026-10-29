import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchesScope} from '../src/features/live/multichannel.ts';
test('multi-platform and store filters compose without conflating numeric IDs',()=>{
 const rows=[{storeId:1,platformCode:'TAOBAO'},{storeId:2,platformCode:'JD'},{storeId:3,platformCode:'JD'}];
 assert.equal(rows.filter(r=>matchesScope(r,'','')).length,3);
 assert.deepEqual(rows.filter(r=>matchesScope(r,'JD','')).map(r=>r.storeId),[2,3]);
 assert.deepEqual(rows.filter(r=>matchesScope(r,'JD','2')).map(r=>r.storeId),[2]);
 assert.equal(rows.filter(r=>matchesScope(r,'TAOBAO','2')).length,0);
});
