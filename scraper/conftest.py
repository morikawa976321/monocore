import os
import sys

import pytest

# tests/ から scraper/ 直下のモジュール（store.py 等）を import できるようにする。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


@pytest.fixture(autouse=True)
def isolated_health_state(tmp_path, monkeypatch):
    """main() を通すテストが、本物の生存記録(scraper/state)を書き換えないようにする。

    本物の記録が偽の成功で更新されると、止まっているジョブを検査が見逃す。
    """
    import health

    monkeypatch.setattr(health, "STATE_DIR", str(tmp_path / "health-state"))
