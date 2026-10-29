"""Upgrade the real V1 foundation schema with rows, including a legacy visitor proof."""
import hashlib
import tempfile
import unittest
from pathlib import Path
from datetime import datetime
from alembic import command
from fastapi import FastAPI
from fastapi.testclient import TestClient
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker
from app.foundation.migrate import configuration,upgrade,assert_ready,HEAD
from app.foundation.api import router
from app.core.database import get_db
from app.core.security import hash_password

class V2MigrationTests(unittest.TestCase):
    def test_existing_single_store_chat_identity_and_knowledge_survive_v1_upgrade(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'v1.db';engine=sa.create_engine('sqlite:///'+str(path),connect_args={'check_same_thread':False})
            command.upgrade(configuration(engine),'20261021_03')
            metadata=sa.MetaData();metadata.reflect(engine)
            def insert(db,name,values):
                table=metadata.tables[name]
                for c in table.columns:
                    if c.name in values or c.nullable or c.server_default or c.primary_key:continue
                    if isinstance(c.type,sa.DateTime):values[c.name]=datetime(2026,10,28)
                    elif isinstance(c.type,sa.JSON):values[c.name]={}
                    elif isinstance(c.type,(sa.Integer,sa.Boolean)):values[c.name]=False if isinstance(c.type,sa.Boolean) else 1
                    else:values[c.name]=''
                db.execute(table.insert().values(**values))
            visitor='old-visitor';proof='v'*40
            with engine.begin() as db:
                insert(db,'tenant',{'id':1,'name':'Existing tenant','active':True})
                insert(db,'channel_account',{'id':1,'tenant_id':1,'entry_code':'old-shop','name':'Original store','platform_code':'SELF','category':'SELF','commerce_enabled':True,'active':True})
                insert(db,'user',{'id':1,'tenant_id':1,'username':'old-agent','display_name':'原客服','kind':'STAFF','user_type':'B','role':'CUSTOMER_SERVICE','active':True,'password_hash':hash_password('old-test-password')})
                insert(db,'user',{'id':2,'tenant_id':1,'username':'old-guest','display_name':'原客户','kind':'GUEST','user_type':'C','role':'GUEST','active':True,'visitor_id':hashlib.sha256(f'1:{visitor}'.encode()).hexdigest(),'visitor_secret_hash':hashlib.sha256(proof.encode()).hexdigest()})
                insert(db,'chat_thread',{'id':1,'tenant_id':1,'account_id':1,'customer_id':2,'active_conversation_id':1,'last_message_id':1})
                insert(db,'conversation',{'id':1,'tenant_id':1,'account_id':1,'user_id':2,'thread_id':1,'status':'WAITING_USER'})
                insert(db,'message',{'id':1,'tenant_id':1,'thread_id':1,'conversation_id':1,'sender_user_id':2,'sender_type':'CUSTOMER','content':'V1 original message','content_type':'text','delivery_status':'LOCAL','citations':[]})
                insert(db,'document',{'id':1,'tenant_id':1,'account_id':1,'title':'Original knowledge','is_active':True})
            upgrade(engine);assert_ready(engine)
            with engine.connect() as db:
                self.assertEqual(db.scalar(sa.text('SELECT content FROM message WHERE id=1')),'V1 original message')
                self.assertEqual(db.scalar(sa.text('SELECT account_id FROM user WHERE id=2')),1)
                self.assertEqual(db.scalar(sa.text('SELECT scope FROM document WHERE id=1')),'STORE')
                self.assertEqual(db.scalar(sa.text('SELECT COUNT(*) FROM staff_account_access')),1)
                self.assertEqual(db.scalar(sa.text('SELECT is_admin FROM user WHERE id=1')),1)
                self.assertEqual(db.scalar(sa.text('SELECT version_num FROM alembic_version')),HEAD)
                self.assertEqual(db.exec_driver_sql('PRAGMA foreign_key_check').all(),[])
            sessions=sessionmaker(engine,expire_on_commit=False);app=FastAPI();app.include_router(router)
            def session():
                with sessions() as db:yield db
            app.dependency_overrides[get_db]=session
            with TestClient(app) as client:
                guest=client.post('/api/auth/guest-session',json={'entry_code':'old-shop','visitor_id':visitor,'visitor_proof':proof})
                self.assertEqual(guest.status_code,200,guest.text);auth={'Authorization':'Bearer '+guest.json()['access_token']}
                chat=client.post('/api/customer/chat',headers=auth)
                self.assertEqual(chat.status_code,200,chat.text);self.assertEqual(chat.json()['thread_id'],1)
                self.assertEqual(client.get('/api/customer/threads/1/messages',headers=auth).json()['items'][0]['content'],'V1 original message')
                login=client.post('/api/auth/login',json={'account':'old-agent','password':'old-test-password'})
                self.assertEqual(login.status_code,200,login.text)
            self.assertEqual(len(list(Path(directory).glob('v1.db.backup-*'))),1)
            upgrade(engine);self.assertEqual(len(list(Path(directory).glob('v1.db.backup-*'))),1)
            engine.dispose()
