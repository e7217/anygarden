"""Local admin token for keyless pairing approval on the node's computer (#1083)."""

from __future__ import annotations

import stat

import pytest

from anygarden.machine_pairing import local_admin


@pytest.mark.req("NODE-28")
def test_issue_writes_a_private_fresh_token(tmp_path):
    first = local_admin.issue(tmp_path)
    assert local_admin.read(tmp_path) == first
    assert stat.S_IMODE(local_admin.token_path(tmp_path).stat().st_mode) == 0o600
    second = local_admin.issue(tmp_path)
    assert second != first and local_admin.read(tmp_path) == second


def test_matches_and_missing():
    assert local_admin.matches("abc", "abc\n")
    assert not local_admin.matches("abc", "abd")
    assert not local_admin.matches(None, "abc")
    assert local_admin.read(__import__("pathlib").Path("/nonexistent-dir")) is None
