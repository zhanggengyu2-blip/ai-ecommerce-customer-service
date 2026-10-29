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
