"""Phase 2 of the browser suite: the sign-in through Authentik and the proxy.

run-e2e.sh runs this file after test_before_owner.py. Its first test signs in
the first member of n8n-admins, who becomes the owner; the other tests rely on
that owner."""
import re
import time
import uuid

import requests
from playwright.sync_api import expect

from conftest import (
    ADMIN,
    ADMIN2,
    AT_AUTHENTIK,
    DIRECT,
    EDITOR_ACCOUNT,
    MEMBER,
    OUTSIDER,
    PROXY,
    STATE,
    create_api_key,
    current_user,
    expect_denied,
    identity_headers,
    in_editor,
    mcp_call,
    n8n_cookies,
    public_api,
    rest,
    setup_pending,
    sign_in,
)

# the webhook behind the forward auth, and the one Traefik lets callers
# without an account reach
HOOK_PATH = "e2e-hook"
OPEN_HOOK_PATH = "open-e2e-hook"
# the API key and the MCP key of n8n-member, which test_keys.py uses after run-e2e.sh moved his last sign-in back
MEMBER_KEY = STATE / "member-api-key"
MEMBER_MCP_KEY = STATE / "member-mcp-key"


def test_the_first_member_of_the_admin_group_lands_in_the_editor_as_owner(admin):
    user = current_user(admin)
    assert user["role"] == "global:owner", user
    assert user["isOwner"] is True, user
    assert (user["email"], user["firstName"], user["lastName"]) == (ADMIN["email"], "Ada", "Admin"), user
    assert not setup_pending()


def test_a_member_of_the_member_group_lands_in_the_editor_as_member(admin, new_page):
    page = new_page()
    sign_in(page, MEMBER)
    in_editor(page)
    user = current_user(page)
    assert user["role"] == "global:member", user
    assert (user["email"], user["firstName"], user["lastName"]) == (MEMBER["email"], "Mia", "Member"), user


def test_a_second_member_of_the_admin_group_is_member_without_the_licence_for_the_admin_role(admin, new_page):
    page = new_page()
    sign_in(page, ADMIN2)
    in_editor(page)
    settings = rest(page, "/rest/settings")
    assert settings["status"] == 200, settings
    # the community edition holds no licence for advanced permissions, which the admin role needs
    assert settings["json"]["data"]["enterprise"]["advancedPermissions"] is False
    user = current_user(page)
    assert user["role"] == "global:member", user


def test_a_user_in_neither_group_is_refused(admin, new_page):
    page = new_page()
    sign_in(page, OUTSIDER)
    expect_denied(page, "n8n-outsider is a member of none of the groups that grant access to n8n: n8n-admins, n8n-members.")
    expect(page.locator('input[type="password"]')).to_have_count(0)
    answer = rest(page, "/rest/login")
    assert answer["status"] == 403, answer
    assert "n8n-outsider is a member of none of the groups" in answer["json"]["message"], answer


def test_groups_the_browser_sends_itself_count_for_nothing(admin, new_page):
    # the outpost replaces the identity headers of the request with its own
    page = new_page(extra_http_headers={"X-authentik-groups": "n8n-admins", "X-authentik-username": "n8n-admin"})
    sign_in(page, OUTSIDER)
    expect_denied(page, "n8n-outsider is a member of none of the groups that grant access to n8n")


def test_identity_headers_from_outside_the_trusted_network_sign_in_nobody(admin):
    # the same headers sign in through the proxy, as the owner's session shows
    assert current_user(admin)["email"] == ADMIN["email"]
    for account in (ADMIN, MEMBER):
        direct = requests.get(f"{DIRECT}/rest/login", headers=identity_headers(account), timeout=30)
        assert direct.status_code == 401, direct.text[:300]
        assert "n8n-auth" not in direct.headers.get("set-cookie", ""), direct.headers


def webhook_node(path, x):
    return {
        "id": str(uuid.uuid4()),
        "name": f"Webhook {path}",
        "type": "n8n-nodes-base.webhook",
        "typeVersion": 2,
        "position": [x, 0],
        "webhookId": str(uuid.uuid4()),
        "parameters": {"httpMethod": "GET", "path": path, "responseMode": "onReceived"},
    }


def test_webhooks_answer_without_a_session(admin):
    workflow = {
        "name": f"e2e webhook {uuid.uuid4()}",
        "nodes": [webhook_node(OPEN_HOOK_PATH, 0), webhook_node(HOOK_PATH, 300)],
        "connections": {},
        "settings": {},
        "active": False,
    }
    created = rest(admin, "/rest/workflows", "POST", workflow)
    assert created["status"] == 200, created
    data = created["json"]["data"]
    activated = rest(admin, f"/rest/workflows/{data['id']}/activate", "POST", {"versionId": data["versionId"]})
    assert activated["status"] == 200, activated

    # n8n registers the webhooks of a published workflow after the request
    # returns and announces no event, so the address is asked again every second
    deadline = time.time() + 60
    while time.time() < deadline and any(requests.get(f"{DIRECT}/webhook/{path}", timeout=30).status_code == 404 for path in (OPEN_HOOK_PATH, HOOK_PATH)):
        time.sleep(1)

    # the open webhook without a cookie and without an identity, through the proxy and directly
    for base in (PROXY, DIRECT):
        answer = requests.get(f"{base}/webhook/{OPEN_HOOK_PATH}", timeout=30, allow_redirects=False)
        assert answer.status_code == 200, f"{base}: {answer.status_code} {answer.text[:300]}"
        assert "Workflow was started" in answer.text, answer.text[:300]
    # identity headers a caller sends to the open webhook through the proxy sign in nobody
    forged = requests.get(f"{PROXY}/webhook/{OPEN_HOOK_PATH}", headers=identity_headers(ADMIN), timeout=30)
    assert forged.status_code == 200, forged.text[:300]
    assert "n8n-auth" not in forged.headers.get("set-cookie", ""), forged.headers
    # identity headers sent directly from outside the trusted network sign in nobody either
    direct = requests.get(f"{DIRECT}/webhook/{HOOK_PATH}", headers=identity_headers(ADMIN), timeout=30)
    assert direct.status_code == 200, direct.text[:300]
    assert "n8n-auth" not in direct.headers.get("set-cookie", ""), direct.headers


def test_a_webhook_behind_the_forward_auth_answers_the_signed_in_user_without_a_cookie(admin):
    # the outpost hands the identity headers of the owner to n8n with the call of the webhook
    answer = admin.request.get(f"{PROXY}/webhook/{HOOK_PATH}", max_redirects=0)
    assert answer.status == 200, f"{answer.status} {answer.text()[:300]}"
    assert "Workflow was started" in answer.text(), answer.text()[:300]
    assert n8n_cookies(answer) == [], answer.headers_array
    # the session of the owner stays as it was
    assert current_user(admin)["email"] == ADMIN["email"]


def test_an_api_key_works_from_outside_the_trusted_network_after_a_sign_in_through_the_proxy(admin, new_page):
    page = new_page()
    sign_in(page, MEMBER)
    in_editor(page)
    key = create_api_key(page, f"e2e {uuid.uuid4()}")
    assert public_api(key)[0] == 200
    MEMBER_KEY.write_text(key)
    # an unknown key gets the answer of n8n
    assert public_api("not-a-key")[0] == 401


def test_an_mcp_key_works_from_outside_the_trusted_network_after_a_sign_in_through_the_proxy(admin, new_page):
    # the owner turns the MCP server of n8n on
    enabled = rest(admin, "/rest/mcp/settings", "PATCH", {"mcpAccessEnabled": True})
    assert enabled["status"] == 200, enabled
    page = new_page()
    sign_in(page, MEMBER)
    in_editor(page)
    created = rest(page, "/rest/mcp/api-key")
    assert created["status"] == 200, created
    key = created["json"]["data"]["apiKey"]
    status, text = mcp_call(key)
    assert status == 200, text
    MEMBER_MCP_KEY.write_text(key)
    # an unknown key gets the answer of n8n
    assert mcp_call("not-a-key")[0] == 401


def test_the_public_api_through_the_proxy_checks_the_groups_and_issues_no_cookie(admin, new_page):
    key = MEMBER_KEY.read_text()
    page = new_page()
    sign_in(page, MEMBER)
    answer = page.request.get(f"{PROXY}/api/v1/workflows", headers={"X-N8N-API-KEY": key}, max_redirects=0)
    assert answer.status == 200, f"{answer.status} {answer.text()[:300]}"
    assert n8n_cookies(answer) == [], answer.headers_array
    # a user in no group gets the refusal of the sign-in, whatever key he sends
    outsider = new_page()
    sign_in(outsider, OUTSIDER)
    refused = outsider.request.get(f"{PROXY}/api/v1/workflows", headers={"X-N8N-API-KEY": key}, max_redirects=0)
    assert refused.status == 403, f"{refused.status} {refused.text()[:300]}"
    assert refused.json()["message"].startswith("n8n-outsider is a member of none of the groups that grant access to n8n"), refused.text()[:300]
    assert n8n_cookies(refused) == []


def test_the_sign_out_of_n8n_signs_out_at_the_outpost(admin, new_page):
    page = new_page()
    sign_in(page, ADMIN2)
    in_editor(page)
    page.locator(EDITOR_ACCOUNT).get_by_role("button").first.click()
    sign_out = page.locator('[data-test-id="main-sidebar-log-out"]')
    expect(sign_out).to_be_visible()
    sign_out.click()
    # n8n ends its cookie and opens its sign-in page, which goes to the sign-out of the outpost and on to Authentik
    expect(page).to_have_url(AT_AUTHENTIK)
    cookies = page.context.cookies()
    assert not [cookie for cookie in cookies if cookie["name"] == "n8n-auth" and cookie["value"]], cookies
    assert not [cookie for cookie in cookies if re.match(r"authentik_proxy_", cookie["name"])], cookies
    # the mark of the sign-out ends with the sign-out of the outpost
    assert not [cookie for cookie in cookies if cookie["name"] == "n8n-auth-signed-out" and cookie["value"]], cookies


def test_the_sign_in_page_of_n8n_leads_a_signed_in_user_into_the_editor(admin, new_page):
    # a reload or a bookmark of the sign-in page signs nobody out, also when
    # n8n holds no session yet and only the outpost knows the user
    page = new_page()
    sign_in(page, MEMBER)
    in_editor(page)
    page.context.clear_cookies(name="n8n-auth")
    assert not [cookie for cookie in page.context.cookies() if cookie["name"] == "n8n-auth"]
    page.goto(f"{PROXY}/signin")
    in_editor(page)
    assert current_user(page)["email"] == MEMBER["email"]
