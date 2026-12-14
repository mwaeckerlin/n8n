"""Phase 4 of the browser suite: API keys and MCP keys after the max age of the sign-in.

run-e2e.sh runs this file after test_sign_in.py wrote the API key and the MCP
key of n8n-member to the volume state, and after it moved his last sign-in
through the proxy nine hours back, past N8N_AUTH_SIGN_IN_MAX_AGE, 8h by
default."""
from conftest import MEMBER, STATE, in_editor, mcp_call, public_api, sign_in


def test_an_api_key_is_refused_once_the_last_sign_in_of_its_owner_is_older_than_the_max_age():
    status, text = public_api((STATE / "member-api-key").read_text())
    assert status == 401, text


def test_an_mcp_key_is_refused_once_the_last_sign_in_of_its_owner_is_older_than_the_max_age():
    status, text = mcp_call((STATE / "member-mcp-key").read_text())
    assert status == 401, text


def test_the_next_sign_in_through_the_proxy_makes_the_api_key_and_the_mcp_key_work_again(new_page):
    page = new_page()
    sign_in(page, MEMBER)
    in_editor(page)
    status, text = public_api((STATE / "member-api-key").read_text())
    assert status == 200, text
    status, text = mcp_call((STATE / "member-mcp-key").read_text())
    assert status == 200, text
