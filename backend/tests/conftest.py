import atexit
import os
import shutil
import sys
import tempfile

# 必须在导入 app 模块之前隔离数据目录
_TMP = tempfile.mkdtemp(prefix="aistudio_test_")
atexit.register(lambda: shutil.rmtree(_TMP, ignore_errors=True))
os.environ["AISTUDIO_DATA"] = _TMP
os.environ.setdefault("AISTUDIO_HOME", "/opt/aistudio")
if "/opt/aistudio/backend" not in sys.path:
    sys.path.insert(0, "/opt/aistudio/backend")

import pytest


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient
    from app import db
    from app.main import app
    db.init()
    return TestClient(app)
