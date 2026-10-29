import unittest
from concurrent.futures import ThreadPoolExecutor
from sqlalchemy import select,func
import test_foundation as F
import test_multichannel as multi
from app.models import ServiceTicket,ChannelEnvelope,ServiceOrder,Message,TicketNote,utcnow

class ServiceTests(unittest.TestCase):
    setUp=F.FoundationTests.setUp
    tearDown=F.FoundationTests.tearDown
    login=F.FoundationTests.login
    guest=F.FoundationTests.guest
    online=F.FoundationTests.online
    send=F.FoundationTests.send
    claim=F.FoundationTests.claim
    cleanup_mysql=F.FoundationTests.cleanup_mysql
    restricted=multi.MultichannelTests.restricted

    def demo(self):
        r=self.client.post('/api/admin/demo/multichannel',headers=self.auth,json={})
        self.assertEqual(r.status_code,200,r.text);return r.json()

    def suggested(self,conversation):
        r=self.client.post(f'/api/agent/conversations/{conversation}/after-sale-draft',headers=self.auth,json={})
        self.assertEqual(r.status_code,200,r.text)
        return r.json()

    def create(self,conversation,key='ticket-request-0001',**extra):
        draft=self.suggested(conversation)['draft'];draft.update(extra)
        return self.client.post('/api/agent/tickets',headers=self.auth,json={**draft,'request_id':key})

    def test_demo_four_order_facts_are_repeatable_and_assistance_creates_no_ticket(self):
        first=self.demo();second=self.demo();self.assertEqual(first['conversations'],second['conversations'])
        self.assertEqual(first['stores'],second['stores'])
        with self.sessions() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(ServiceOrder)),4)
            self.assertEqual(db.scalar(select(func.count()).select_from(ChannelEnvelope)),4)
        draft=self.suggested(first['conversations'][0]);self.assertEqual(draft['mode'],'RULE_DEMO')
        self.assertIn('超过约定发货时间',draft['summary']);self.assertEqual(draft['draft']['ticket_type'],'SHIPMENT_DELAYED')
        self.assertTrue(draft['knowledge_sources'])
        self.assertEqual(self.suggested(first['conversations'][1])['draft']['ticket_type'],'LOGISTICS_EXCEPTION')
        with self.sessions() as db:self.assertEqual(db.scalar(select(func.count()).select_from(ServiceTicket)),0)
        for c in first['conversations']:
            context=self.client.get(f'/api/agent/conversations/{c}/context',headers=self.auth).json()
            self.assertEqual(len(context['orders']),1);self.assertEqual(context['orders'][0]['data_source'],'MOCK')

    def test_external_ids_are_namespaced_and_duplicate_delivery_is_idempotent(self):
        seed=self.demo();a,b=seed['stores']
        payload_a={'msg_id':'same-id','buyer_id':'a','session_id':'same-session','text':'测试淘宝'}
        payload_b={'event_id':'same-id','customer':'a','chat_id':'same-session','content':'测试京东'}
        responses=[]
        for store,payload in [(a,payload_a),(b,payload_b)]:
            r=self.client.post(f'/api/agent/stores/{store}/simulate-message',headers=self.auth,json={'payload':payload})
            self.assertEqual(r.status_code,200,r.text);responses.append(r.json())
            repeated=self.client.post(f'/api/agent/stores/{store}/simulate-message',headers=self.auth,json={'payload':payload})
            self.assertEqual(repeated.json()['message']['id'],r.json()['message']['id']);self.assertTrue(repeated.json()['duplicate'])
        self.assertNotEqual(responses[0]['conversation_id'],responses[1]['conversation_id'])
        payload_a['text']='更改内容'
        self.assertEqual(self.client.post(f'/api/agent/stores/{a}/simulate-message',headers=self.auth,json={'payload':payload_a}).status_code,409)
        with self.sessions() as db:self.assertEqual(db.scalar(select(func.count()).select_from(ChannelEnvelope)),6)

    def test_ticket_create_assign_transitions_notes_and_retry(self):
        demo=self.demo();c=demo['conversations'][0]
        r=self.create(c);self.assertEqual(r.status_code,200,r.text);t=r.json()
        self.assertEqual(self.create(c).json()['id'],t['id'])
        # Different operators / request IDs confirming the same draft do not duplicate it.
        self.assertEqual(self.create(c,key='different-request').json()['id'],t['id'])
        self.assertEqual(self.create(c,description='changed').status_code,409)
        body={'expected_revision':1,'request_id':'update-request-01','status':'PROCESSING','assignee_id':self.a['user_id']}
        path=f"/api/agent/tickets/{t['id']}"
        r=self.client.patch(path,headers=self.auth,json=body);self.assertEqual(r.status_code,200,r.text)
        self.assertEqual(self.client.patch(path,headers=self.auth,json=body).json()['revision'],2)
        self.assertEqual(self.client.patch(path,headers=self.auth,json={**body,'request_id':'another-update'}).status_code,409)
        r=self.client.patch(path,headers=self.auth,json={'expected_revision':2,'request_id':'resolve-request','status':'RESOLVED'})
        self.assertEqual(r.status_code,422)
        r=self.client.patch(path,headers=self.auth,json={'expected_revision':2,'request_id':'resolve-request','status':'RESOLVED','resolution':'已核实模拟异常，已向客户说明后续处理安排'})
        self.assertEqual(r.status_code,200,r.text)
        r=self.client.patch(path,headers=self.auth,json={'expected_revision':3,'request_id':'close-request','status':'CLOSED'})
        self.assertEqual(r.status_code,200,r.text);self.assertEqual(len(r.json()['notes']),4)
        self.assertEqual(self.client.get('/api/agent/tickets?status=CLOSED',headers=self.auth).json()['total'],1)
        self.assertIsNotNone(r.json()['order'])

    def test_same_tenant_ticket_order_channel_and_assignment_permissions(self):
        demo=self.demo();a,b=demo['stores'];ca,cb=demo['conversations'][:2]
        uid,auth=self.restricted([a]);tb=self.create(cb).json();ta=self.create(ca,key='ticket-request-a').json()
        self.assertEqual(self.client.get('/api/agent/tickets',headers=auth).json()['total'],1)
        self.assertEqual(self.client.get(f"/api/agent/tickets/{tb['id']}",headers=auth).status_code,404)
        self.assertEqual(self.client.patch(f"/api/agent/tickets/{tb['id']}",headers=auth,json={'request_id':'no-access','expected_revision':1,'status':'PROCESSING'}).status_code,404)
        self.assertEqual(self.client.post('/api/agent/tickets',headers=auth,json={**self.suggested(cb)['draft'],'request_id':'forbidden-create'}).status_code,404)
        self.assertEqual(self.client.get(f"/api/agent/stores/{a}/orders/{tb['order_id']}",headers=auth).status_code,404)
        self.assertEqual(self.client.get(f'/api/agent/conversations/{cb}/context',headers=auth).status_code,404)
        self.assertEqual(self.client.post(f'/api/agent/stores/{b}/simulate-message',headers=auth,json={'payload':{}}).status_code,404)
        self.assertEqual(self.client.patch(f"/api/agent/tickets/{tb['id']}",headers=self.auth,json={'request_id':'bad-assignee','expected_revision':1,'assignee_id':uid}).status_code,422)
        self.assertEqual(self.create(ca,key='wrong-order-request',order_id=tb['order_id'],source='MANUAL').status_code,404)
        self.assertEqual(self.create(ca,key='wrong-message-request',source_message_id=self.suggested(cb)['draft']['source_message_id']).status_code,422)
        customer,thread,c=self.guest()
        self.assertEqual(self.client.get('/api/agent/tickets',headers=customer).status_code,403)

    def test_simultaneous_delivery_and_confirmation_create_one_record(self):
        seed=self.demo();sid=seed['stores'][0];c=seed['conversations'][0]
        payload={'payload':{'msg_id':'race-message','buyer_id':'race','session_id':'race','text':'配送问题'}}
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(lambda _:self.client.post(f'/api/agent/stores/{sid}/simulate-message',headers=self.auth,json=payload),range(2)))
        self.assertEqual([r.status_code for r in results],[200,200]);self.assertEqual(results[0].json()['message']['id'],results[1].json()['message']['id'])
        body={**self.suggested(c)['draft'],'request_id':'race-ticket-create'}
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(lambda _:self.client.post('/api/agent/tickets',headers=self.auth,json=body),range(2)))
        self.assertEqual([r.status_code for r in results],[200,200]);self.assertEqual(results[0].json()['id'],results[1].json()['id'])
        with self.sessions() as db:self.assertEqual(db.scalar(select(func.count()).select_from(ServiceTicket)),1)

    def test_manual_ticket_without_order_and_disabled_store_rules(self):
        customer,thread,c=self.guest();self.send(customer,thread,content='商品存在质量问题')
        body={'conversation_id':c['id'],'request_id':'manual-no-order','ticket_type':'PRODUCT_ISSUE','description':'客户反馈商品问题'}
        r=self.client.post('/api/agent/tickets',headers=self.auth,json=body);self.assertEqual(r.status_code,200,r.text)
        self.assertIsNone(r.json()['order_id'])
        self.client.patch(f"/api/admin/stores/{self.a['account_id']}",headers=self.auth,json={'active':False})
        self.assertEqual(self.client.get(f"/api/agent/tickets/{r.json()['id']}",headers=self.auth).status_code,404)

    def test_multiple_orders_require_explicit_order_selection(self):
        from datetime import timedelta
        demo=self.demo();c=demo['conversations'][0]
        with self.sessions.begin() as db:
            existing=db.scalar(select(ServiceOrder).where(ServiceOrder.conversation_id==c))
            db.add(ServiceOrder(tenant_id=existing.tenant_id,account_id=existing.account_id,customer_id=existing.customer_id,
                external_order_id='second-normal-order',status='PENDING_SHIPMENT',shipment_status='NOT_SHIPPED',
                product_name='另一笔模拟订单',amount='99.00',promised_ship_at=utcnow()+timedelta(days=1)))
        suggestion=self.suggested(c)
        self.assertIsNone(suggestion['draft']['order_id']);self.assertIn('多笔关联订单',suggestion['summary'])

from app.models import ExceptionEvent, IntegrationCredential

class EventTests(unittest.TestCase):
    setUp=F.FoundationTests.setUp
    tearDown=F.FoundationTests.tearDown
    login=F.FoundationTests.login
    guest=F.FoundationTests.guest
    online=F.FoundationTests.online
    send=F.FoundationTests.send
    claim=F.FoundationTests.claim
    cleanup_mysql=F.FoundationTests.cleanup_mysql
    restricted=multi.MultichannelTests.restricted
    demo=ServiceTests.demo
    suggested=ServiceTests.suggested
    create=ServiceTests.create

    def key(self,stores,ack=False,auth=None):
        r=self.client.post('/api/admin/integration-credentials',headers=auth or self.auth,json={'name':'Coo test','store_ids':stores,'can_ack':ack})
        self.assertEqual(r.status_code,200,r.text)
        return r.json(),{'Authorization':'Bearer '+r.json()['access_token']}

    def test_atomic_event_deduplication_and_sensitive_data_minimization(self):
        demo=self.demo();c=demo['conversations'][0];t=self.create(c,description='客户手机号 13800000000 地址秘密街道，完整聊天内容').json()
        again=self.create(c,description='客户手机号 13800000000 地址秘密街道，完整聊天内容').json();self.assertEqual(t['id'],again['id'])
        events=self.client.get('/api/agent/exception-events',headers=self.auth)
        self.assertEqual(events.json()['total'],1)
        for word in ['13800000000','秘密街道','完整聊天内容','description','payload']:self.assertNotIn(word,events.text)
        with self.sessions() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(ExceptionEvent)),1)
            self.assertEqual(db.scalar(select(ExceptionEvent.ticket_id)),t['id'])
        # Force event creation failure: no ticket can commit without its event.
        from unittest.mock import patch
        before=self.client.get('/api/agent/tickets',headers=self.auth).json()['total']
        with patch('app.foundation.ticket_hooks.created',side_effect=RuntimeError('outbox unavailable')):
            with self.assertRaises(RuntimeError):self.create(demo['conversations'][1],key='rollback-ticket')
        self.assertEqual(self.client.get('/api/agent/tickets',headers=self.auth).json()['total'],before)

    def test_dedicated_scoped_credentials_pagination_ack_and_revocation(self):
        demo=self.demo();a,b=demo['stores'];ta=self.create(demo['conversations'][0]).json();tb=self.create(demo['conversations'][1],key='event-ticket-b').json()
        key,auth=self.key([a],True)
        self.assertEqual(self.client.get('/api/integrations/coo/events',headers=self.auth).status_code,401)
        self.assertEqual(self.client.get('/api/agent/tickets',headers=auth).status_code,401)
        response=self.client.get('/api/integrations/coo/events?limit=1',headers=auth)
        self.assertEqual(response.status_code,200,response.text);page=response.json()
        self.assertEqual(len(page['items']),1);event=page['items'][0];self.assertEqual(event['store_id'],a)
        self.assertEqual(self.client.get(f"/api/integrations/coo/events?after_sequence={page['next_sequence']}",headers=auth).json()['items'],[])
        ack=self.client.post(f"/api/integrations/coo/events/{event['event_id']}/ack",headers=auth)
        self.assertEqual(ack.status_code,200,ack.text);self.assertEqual(ack.json()['status'],'ACKNOWLEDGED')
        self.assertEqual(self.client.post(f"/api/integrations/coo/events/{event['event_id']}/ack",headers=auth).json()['acknowledged_at'],ack.json()['acknowledged_at'])
        all_events=self.client.get('/api/agent/exception-events',headers=self.auth).json()['items']
        foreign=next(e for e in all_events if e['store_id']==b)
        self.assertEqual(self.client.post(f"/api/integrations/coo/events/{foreign['event_id']}/ack",headers=auth).status_code,404)
        listed=self.client.get('/api/admin/integration-credentials',headers=self.auth);self.assertNotIn(key['access_token'],listed.text)
        with self.sessions() as db:self.assertNotEqual(db.get(IntegrationCredential,key['id']).key_hash,key['access_token'])
        self.client.delete(f"/api/admin/integration-credentials/{key['id']}",headers=self.auth)
        self.assertEqual(self.client.get('/api/integrations/coo/events',headers=auth).status_code,401)

    def test_customer_and_restricted_staff_cannot_export_enterprise_events(self):
        demo=self.demo();a,b=demo['stores'];self.create(demo['conversations'][0]);self.create(demo['conversations'][1],key='event-ticket-b')
        uid,staff=self.restricted([a]);customer,_,_=self.guest()
        self.assertEqual(self.client.get('/api/agent/exception-events',headers=customer).status_code,403)
        self.assertEqual(self.client.get('/api/integrations/coo/events',headers=customer).status_code,401)
        self.assertEqual(self.client.get('/api/agent/exception-events',headers=staff).json()['total'],1)
        self.assertEqual(self.client.post('/api/admin/integration-credentials',headers=staff,json={'name':'hack','store_ids':[a]}).status_code,403)
        key,auth=self.key([a])
        event=self.client.get('/api/integrations/coo/events',headers=auth).json()['items'][0]
        self.assertEqual(self.client.post(f"/api/integrations/coo/events/{event['event_id']}/ack",headers=auth).status_code,403)
        self.client.patch(f'/api/admin/stores/{a}',headers=self.auth,json={'active':False})
        self.assertEqual(self.client.get('/api/integrations/coo/events',headers=auth).json()['items'],[])
