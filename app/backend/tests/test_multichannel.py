"""V2 permissions are tested with two stores in one tenant, not just two tenants."""
import unittest
from sqlalchemy import select, func
from app.models import User, ChannelAccount, StaffAccountAccess, ChatThread, Message
import test_foundation as F


class MultichannelTests(unittest.TestCase):
    setUp=F.FoundationTests.setUp
    tearDown=F.FoundationTests.tearDown
    login=F.FoundationTests.login
    guest=F.FoundationTests.guest
    online=F.FoundationTests.online
    send=F.FoundationTests.send
    claim=F.FoundationTests.claim
    cleanup_mysql=F.FoundationTests.cleanup_mysql

    def second_store(self):
        r=self.client.post('/api/admin/stores',headers=self.auth,json={'name':'京东 B', 'platform_code':'JD','entry_code':'jd-b'})
        self.assertEqual(r.status_code,200,r.text)
        return r.json()['id']

    def restricted(self,store_ids):
        r=self.client.post('/api/admin/users',headers=self.auth,json={'username':'restricted','display_name':'受限客服',
            'password':F.PASSWORD,'store_ids':store_ids})
        self.assertEqual(r.status_code,200,r.text)
        return r.json()['id'],self.login('restricted')

    def test_same_tenant_scope_filter_and_grants(self):
        second=self.second_store();uid,auth=self.restricted([self.a['account_id']])
        _,ta,ca=self.guest();_,tb,cb=self.guest('jd-b')
        self.assertEqual(self.client.get('/api/agent/threads',headers=self.auth).json()['total'],2)
        self.assertEqual(self.client.get('/api/agent/threads?platform_code=JD',headers=self.auth).json()['total'],1)
        self.assertEqual(self.client.get('/api/agent/threads',headers=auth).json()['total'],1)
        self.assertEqual(self.client.get(f'/api/agent/threads?store_id={second}',headers=auth).status_code,404)
        self.assertEqual(self.client.get(f'/api/agent/threads/{tb}/messages',headers=auth).status_code,404)
        self.assertEqual(self.client.get(f"/api/admin/conversations/{cb['id']}",headers=auth).status_code,404)
        self.online(auth);self.assertEqual(self.claim(cb,auth).status_code,404)
        self.assertEqual(self.client.post('/api/admin/stores',headers=auth,json={'name':'bad','platform_code':'SELF','entry_code':'bad-store'}).status_code,403)
        self.assertEqual(self.client.put(f'/api/admin/users/{uid}/stores',headers=self.auth,json={'store_ids':[second]}).status_code,200)
        self.assertEqual(self.client.get(f'/api/agent/threads/{tb}/messages',headers=auth).status_code,200)
        self.assertEqual(self.client.get(f'/api/agent/threads/{ta}/messages',headers=auth).status_code,404)
        self.assertEqual(self.client.put(f'/api/admin/users/{uid}/stores',headers=auth,json={'store_ids':[self.a['account_id']]}).status_code,403)

    def test_guest_identity_binds_store_and_disabled_store_can_be_restored(self):
        second=self.second_store();aa,ta,ca=self.guest();bb,tb,cb=self.guest('jd-b')
        self.assertNotEqual(ca['user_id'],cb['user_id'])
        self.assertEqual(self.client.get(f'/api/customer/threads/{tb}/messages',headers=aa).status_code,404)
        self.assertEqual(self.client.patch(f'/api/admin/stores/{second}',headers=self.auth,json={'active':False}).status_code,200)
        self.assertEqual(self.send(bb,tb).status_code,403)
        self.assertEqual(self.client.get('/api/agent/threads',headers=self.auth).json()['total'],1)
        self.assertEqual(self.client.patch(f'/api/admin/stores/{self.a["account_id"]}',headers=self.auth,json={'active':False}).status_code,200)
        self.assertEqual(self.client.get('/api/auth/me',headers=self.auth).status_code,200)
        self.assertEqual(self.client.patch(f'/api/admin/stores/{second}',headers=self.auth,json={'active':True}).status_code,200)
        self.assertEqual(self.send(bb,tb).status_code,200)

    def test_new_store_never_implicitly_grants_existing_staff(self):
        uid,auth=self.restricted([self.a['account_id']]);second=self.second_store()
        self.assertEqual([s['id'] for s in self.client.get('/api/admin/stores',headers=auth).json()['items']],[self.a['account_id']])
        self.assertEqual(self.client.put(f'/api/admin/users/{uid}/stores',headers=self.auth,json={'store_ids':[self.b['account_id']]}).status_code,404)
        self.assertEqual(self.client.get('/api/admin/stores?management=true',headers=auth).status_code,403)

import test_models_knowledge as fixtures
from app.foundation import workers as W, retrieval as Q, model_runtime as M
from app.models import QuestionTrace, Chunk, Document

class MultistoreAiTests(unittest.TestCase):
    setUp=fixtures.ModelsKnowledgeTests.setUp
    tearDown=fixtures.ModelsKnowledgeTests.tearDown
    provider=fixtures.ModelsKnowledgeTests.provider
    models_body=fixtures.ModelsKnowledgeTests.models_body
    configure=fixtures.ModelsKnowledgeTests.configure
    category=fixtures.ModelsKnowledgeTests.category
    publish=fixtures.ModelsKnowledgeTests.publish
    finish_publish=fixtures.ModelsKnowledgeTests.finish_publish
    login=F.FoundationTests.login
    guest=F.FoundationTests.guest
    online=F.FoundationTests.online
    send=F.FoundationTests.send
    claim=F.FoundationTests.claim
    cleanup_mysql=F.FoundationTests.cleanup_mysql
    second_store=MultichannelTests.second_store
    restricted=MultichannelTests.restricted

    def test_publication_recall_reply_and_traces_follow_actual_store(self):
        self.configure();cat=self.category();aid=self.a['account_id']
        first=self.publish(cat,text='A 店专属口令 AA-SECRET。',store_id=aid);self.finish_publish(first)
        second=self.second_store()
        result=self.publish(cat,text='B 店专属口令 BB-SECRET。',store_id=second);self.finish_publish(result)
        shared=self.publish(cat,title='公司规范',text='共享规范：礼貌接待。',scope='TENANT');self.finish_publish(shared)
        uid,auth=self.restricted([aid])
        self.assertEqual(self.client.get(f"/api/admin/documents/{result['document_id']}",headers=auth).status_code,404)
        self.assertEqual(self.client.get('/api/admin/knowledge/jobs/'+result['job']['id'],headers=auth).status_code,404)
        self.assertEqual(self.client.post('/api/admin/recall-tests',headers=auth,json={'store_id':second,'query':'口令'}).status_code,404)
        for sid,expected,forbidden in [(aid,'AA-SECRET','BB-SECRET'),(second,'BB-SECRET','AA-SECRET')]:
            response=self.client.post('/api/admin/recall-tests',headers=self.auth,json={'store_id':sid,'query':'口令与共享规范'})
            self.assertEqual(response.status_code,200,response.text)
            self.assertIn(expected,response.text);self.assertNotIn(forbidden,response.text)
            self.assertIn('共享规范',response.text)
        r=self.client.put('/api/admin/settings/reception',headers=self.auth,json={'enabled':True,'expected_version':0})
        self.assertEqual(r.status_code,200,r.text)
        customer,thread,c=self.guest('jd-b');self.send(customer,thread,content='B店的口令？');W.run_once(self.sessions)
        rows=self.client.get(f'/api/customer/threads/{thread}/messages',headers=customer).json()['items']
        self.assertIn('BB-SECRET',rows[-1]['content']);self.assertNotIn('AA-SECRET',str(rows))
        trace=rows[-1]['trace_id']
        self.assertEqual(self.client.get('/api/admin/traces/'+trace,headers=auth).status_code,404)
        with self.sessions() as db:self.assertEqual(db.scalar(select(QuestionTrace.account_id).where(QuestionTrace.trace_id==trace)),second)
        changed=self.client.put('/api/admin/settings/models',headers=self.auth,json=self.models_body(1,512,False))
        self.assertTrue(changed.json()['preparing']);W.run_once(self.sessions)
        with self.sessions() as db:self.assertTrue(all(len(c.embedding)==512 for c in db.scalars(select(Chunk)).all()))

    def test_disabled_store_during_model_call_discards_reply(self):
        self.configure();cat=self.category();aid=self.a['account_id'];second=self.second_store()
        self.finish_publish(self.publish(cat,store_id=second))
        self.client.put('/api/admin/settings/reception',headers=self.auth,json={'enabled':True,'expected_version':0})
        customer,thread,c=self.guest('jd-b');self.send(customer,thread,content='测试口令')
        self.answer_hook=lambda:self.client.patch(f'/api/admin/stores/{second}',headers=self.auth,json={'active':False})
        W.run_once(self.sessions)
        with self.sessions() as db:self.assertEqual(db.scalar(select(func.count()).select_from(Message).where(Message.sender_type=='AI')),0)

    def test_automatic_reception_uses_scoped_mock_order_facts_and_published_sources(self):
        from app.models import ServiceOrder,Document
        from datetime import timedelta
        self.configure()
        seed=self.client.post('/api/admin/demo/multichannel',headers=self.auth,json={}).json()
        sid=seed['stores'][0]
        with self.sessions() as db:
            doc=db.scalar(select(Document).where(Document.account_id==sid))
            category=doc.category_id;document=doc.id
        self.finish_publish(self.publish(category,document=document,store_id=sid,text='发货延迟需客服核实并确认创建售后工单。'))
        enabled=self.client.put('/api/admin/settings/reception',headers=self.auth,json={'enabled':True,'expected_version':0})
        self.assertEqual(enabled.status_code,200,enabled.text)
        with self.sessions.begin() as db:
            db.add(ServiceOrder(tenant_id=self.a['tenant_id'],account_id=sid,external_order_id='ai-order',
                status='PENDING_SHIPMENT',shipment_status='NOT_SHIPPED',product_name='模拟商品',amount='129.00',
                promised_ship_at=__import__('app.models',fromlist=['utcnow']).utcnow()-timedelta(days=1)))
        incoming=self.client.post(f'/api/agent/stores/{sid}/simulate-message',headers=self.auth,json={'payload':{
            'msg_id':'ai-order-message','buyer_id':'ai-buyer','session_id':'ai-session','text':'订单为什么迟迟没发货？','order_no':'ai-order'}})
        self.assertEqual(incoming.status_code,200,incoming.text);cid=incoming.json()['conversation_id']
        self.assertTrue(W.run_once(self.sessions))
        messages=self.client.get(f'/api/agent/conversations/{cid}/messages',headers=self.auth).json()['items']
        self.assertEqual(messages[-1]['sender_type'],'AI');self.assertIn('已超过约定发货时间',messages[-1]['content'])
        self.assertEqual(messages[-1]['citations'][0]['document_id'],document)
        with self.sessions() as db:
            trace=db.scalar(select(QuestionTrace).where(QuestionTrace.trace_id==messages[-1]['trace_id']))
            self.assertEqual(trace.account_id,sid);self.assertEqual(trace.route,'ORDER')
            self.assertEqual(trace.context_sources['orders'][0]['external_order_id'],'ai-order')
