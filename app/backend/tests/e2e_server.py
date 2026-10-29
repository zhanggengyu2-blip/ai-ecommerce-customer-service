"""Disposable browser-test server. Never points at a user's existing database."""
import os
from pathlib import Path
import sys
import secrets
import tempfile

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
# A new directory is created for every process, including after failed browser tests.
directory=tempfile.TemporaryDirectory(prefix='service-v2-e2e-')
os.environ.update(FOUNDATION_ENABLED='true',DATABASE_URL='sqlite:///'+str(Path(directory.name)/'test.db'),
    JWT_SECRET=secrets.token_urlsafe(48),MODEL_WORKER_ENABLED='false',DEMO_ENABLED='false',
    BOOTSTRAP_ADMIN_PASSWORD='',OPENSEARCH_URL='',MINIO_ENDPOINT='')
from cryptography.fernet import Fernet
os.environ['MODEL_ENCRYPTION_KEY']=Fernet.generate_key().decode()
from app.core.database import engine,SessionLocal
from app.foundation.migrate import upgrade
from app.scripts.bootstrap_foundation import create_store
upgrade(engine)
with SessionLocal.begin() as db:
    create_store(db,name='浏览器测试企业',entry_code='e2e-store',username='e2e-agent',password='e2e-test-password-2026')
import uvicorn
try:
    uvicorn.run('app.main:app',host='127.0.0.1',port=int(os.environ.get('E2E_PORT','8092')),log_level='warning')
finally:
    engine.dispose();directory.cleanup()
