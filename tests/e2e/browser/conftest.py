"""Shared settings of the browser suite: addresses, readiness of the services,
the accounts of Authentik and the sign-in there.

The browser reaches Traefik as http://proxy:8080, which sends every request
through the forward auth of the Authentik outpost, and Authentik as
http://authentik:9000. It also reaches n8n directly as http://n8n:5678, from
an address outside the network n8n trusts."""
import os
import re
import time
from pathlib import Path
from urllib.parse import urlparse

import pytest
import requests
from playwright.sync_api import Page, expect

PROXY = "http://proxy:8080"
AUTHENTIK = "http://authentik:9000"
DIRECT = "http://n8n:5678"
PASSWORD = os.environ["N8N_E2E_USER_PASSWORD"]
AUTHENTIK_TOKEN = os.environ["N8N_E2E_AUTHENTIK_TOKEN"]
# Authentik migrates its database at the first start, the worker applies the
# blueprint after it, and the embedded outpost then learns the provider
STARTUP_BOUND = 900
# the volume of tests/e2e/docker-compose.yml that carries an API key from one
# step of tests/run-e2e.sh to the next
STATE = Path("/state")

# the accounts of tests/e2e/authentik/blueprints/n8n.yaml
ADMIN = {"username": "n8n-admin", "email": "admin@e2e.example", "name": "Ada Admin", "groups": "n8n-admins|n8n-others"}
ADMIN2 = {"username": "n8n-admin2", "email": "admin2@e2e.example", "name": "Alan Admin", "groups": "n8n-admins"}
MEMBER = {"username": "n8n-member", "email": "member@e2e.example", "name": "Mia Member", "groups": "n8n-members"}
OUTSIDER = {"username": "n8n-outsider", "email": "outsider@e2e.example", "name": "Otto Outsider", "groups": "n8n-others"}
LINKED = {"username": "n8n-linked", "email": "linked@e2e.example", "name": "Lina Linked", "groups": "n8n-members"}
IMPOSTOR = {"username": "n8n-impostor", "email": "before-proxy@e2e.example", "name": "Ivo Impostor", "groups": "n8n-members"}

DENIED = "Access to n8n denied"
# an element of the editor of n8n that only a signed-in user sees: the account
# at the foot of its sidebar
EDITOR_ACCOUNT = '[data-test-id="main-sidebar-account"]'


def wait_for(url, ok, deadline):
    """until GET url answers so that ok(response) holds; the services announce
    no readiness event, so the address is asked again every two seconds"""
    last = None
    while time.time() < deadline:
        try:
            response = requests.get(url, timeout=10, allow_redirects=False)
            if ok(response):
                return
            last = f"status {response.status_code}, location {response.headers.get('location')}"
        except requests.RequestException as error:
            last = error
        time.sleep(2)
    raise TimeoutError(f"{url} was not ready within {STARTUP_BOUND}s: {last}")


@pytest.fixture(scope="session", autouse=True)
def stack_ready():
    deadline = time.time() + STARTUP_BOUND
    wait_for(f"{DIRECT}/healthz/readiness", lambda response: response.status_code == 200, deadline)
    # the outpost knows the provider once it sends the browser to Authentik
    wait_for(f"{PROXY}/", lambda response: response.status_code == 302 and response.headers.get("location", "").startswith(AUTHENTIK), deadline)


@pytest.fixture
def new_page(browser):
    """A page in a context of its own, so every account signs in in its own browser."""
    contexts = []

    def make(**options):
        context = browser.new_context(**options)
        contexts.append(context)
        page = context.new_page()
        # an Authentik page renders its flow with several API calls, and n8n loads its editor
        page.set_default_timeout(60_000)
        return page

    yield make
    for context in contexts:
        context.close()


AT_AUTHENTIK = re.compile("^" + re.escape(AUTHENTIK) + "/")


def back_at_proxy(url):
    parsed = urlparse(url)
    return f"{parsed.scheme}://{parsed.netloc}" == PROXY and not parsed.path.startswith("/outpost.goauthentik.io/")


def sign_in(page: Page, account):
    """open n8n through the proxy, sign in at Authentik as the account, and wait
    until the browser is back at n8n"""
    page.goto(f"{PROXY}/")
    expect(page).to_have_url(AT_AUTHENTIK)
    uid = page.locator('input[name="uidField"]')
    uid.fill(account["username"])
    uid.press("Enter")
    password = page.locator('ak-stage-password input[type="password"]')
    password.fill(PASSWORD)
    password.press("Enter")
    page.wait_for_url(back_at_proxy)


def in_editor(page: Page):
    """the editor of n8n routes a signed-in user from / to its start page, and
    shows the account in its sidebar, never its sign-in form or its owner setup"""
    page.wait_for_url(lambda url: back_at_proxy(url) and urlparse(url).path != "/")
    expect(page.locator(EDITOR_ACCOUNT)).to_be_visible()
    path = urlparse(page.url).path
    assert path not in ("/signin", "/setup"), page.url
    expect(page.locator('input[type="password"]')).to_have_count(0)
    # the page holds a session of n8n
    current_user(page)


def browser_id(page: Page):
    """the browser ID the editor of n8n keeps for the page and sends with each
    of its REST calls"""
    return page.evaluate("() => localStorage.getItem('n8n-browserId')")


def rest(page: Page, path, method="GET", body=None):
    """status and JSON of a REST call of n8n with the session of the page,
    sent as the editor sends it, with its browser ID"""
    return page.evaluate(
        """async ([path, method, body]) => {
            const headers = {};
            const browserId = localStorage.getItem('n8n-browserId');
            if (browserId) headers['browser-id'] = browserId;
            if (body !== null) headers['Content-Type'] = 'application/json';
            const response = await fetch(path, {
                method,
                credentials: 'include',
                headers,
                body: body === null ? undefined : JSON.stringify(body),
            });
            const text = await response.text();
            let json = null;
            try { json = JSON.parse(text); } catch {}
            return { status: response.status, json, text: text.slice(0, 500) };
        }""",
        [path, method, body],
    )


def current_user(page: Page):
    answer = rest(page, "/rest/login")
    assert answer["status"] == 200, answer
    return answer["json"]["data"]


def identity_headers(account):
    """the headers the outpost hands to n8n for the account"""
    return {
        "X-authentik-username": account["username"],
        "X-authentik-email": account["email"],
        "X-authentik-name": account["name"],
        "X-authentik-groups": account["groups"],
        "X-authentik-uid": f"uid-{account['username']}",
    }


def setup_pending():
    """whether n8n still offers its owner setup, read without a session"""
    answer = requests.get(f"{DIRECT}/rest/settings", timeout=30)
    assert answer.status_code == 200, answer.text[:300]
    return answer.json()["data"]["userManagement"]["showSetupOnFirstLoad"]


def expect_denied(page: Page, text):
    expect(page.get_by_role("heading", name=DENIED)).to_be_visible()
    expect(page.get_by_text(text)).to_be_visible()


def n8n_cookies(response):
    """the cookies n8n-auth a Playwright response sets"""
    return [header["value"] for header in response.headers_array if header["name"].lower() == "set-cookie" and header["value"].startswith("n8n-auth=")]


def create_api_key(page: Page, label):
    """an API key of the public API with every scope n8n grants the account of the page"""
    scopes = rest(page, "/rest/api-keys/scopes")
    assert scopes["status"] == 200, scopes
    created = rest(page, "/rest/api-keys", "POST", {"label": label, "scopes": scopes["json"]["data"], "expiresAt": None})
    assert created["status"] == 200, created
    return created["json"]["data"]["rawApiKey"]


def public_api(key):
    """status and start of the answer of the public API to the API key, sent
    directly from the browser container, outside the trusted network"""
    answer = requests.get(f"{DIRECT}/api/v1/workflows", headers={"X-N8N-API-KEY": key}, timeout=30)
    assert "n8n-auth" not in answer.headers.get("set-cookie", ""), answer.headers
    return answer.status_code, answer.text[:300]


def mcp_call(key):
    """status of the answer of the MCP server of n8n to the request initialize
    with the MCP key, sent directly from the browser container, outside the
    trusted network, and the start of a refusal; the server may answer with an
    event stream, so only a refusal is read"""
    with requests.post(
        f"{DIRECT}/mcp-server/http",
        headers={"Authorization": f"Bearer {key}", "Accept": "application/json, text/event-stream"},
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "n8n-e2e", "version": "1"}}},
        timeout=30,
        stream=True,
    ) as answer:
        assert "n8n-auth" not in answer.headers.get("set-cookie", ""), answer.headers
        return answer.status_code, "" if answer.status_code == 200 else answer.text[:300]


def authentik_api(method, path, **options):
    """a call of the API of Authentik with the token of the blueprint"""
    answer = requests.request(method, f"{AUTHENTIK}/api/v3/{path}", headers={"Authorization": f"Bearer {AUTHENTIK_TOKEN}"}, timeout=30, **options)
    assert answer.status_code < 300, f"{method} {path}: {answer.status_code} {answer.text[:300]}"
    return answer.json() if answer.text else None


def set_membership(group, account, member):
    """adds the account to the group of Authentik, or removes it"""
    group_pk = authentik_api("GET", "core/groups/", params={"name": group})["results"][0]["pk"]
    user_pk = authentik_api("GET", "core/users/", params={"username": account["username"]})["results"][0]["pk"]
    authentik_api("POST", f"core/groups/{group_pk}/{'add_user' if member else 'remove_user'}/", json={"pk": user_pk})


def status_through_proxy(page: Page, wanted, bound):
    """seconds until /rest/login through the proxy answers the page with the
    status wanted, and that answer; the outpost announces no event when it
    learns new groups, so the page asks again every two seconds; a navigation
    follows the outpost through Authentik, and it carries the browser ID of the
    editor, to which n8n binds the session"""
    identifier = browser_id(page)
    assert identifier, f"the editor kept no browser ID for {page.url}"
    page.set_extra_http_headers({"browser-id": identifier})
    try:
        start = time.time()
        last = None
        while time.time() - start < bound:
            response = page.goto(f"{PROXY}/rest/login")
            last = (response.status, response.text()[:300])
            if response.status == wanted:
                return time.time() - start, response
            time.sleep(2)
        raise TimeoutError(f"/rest/login did not answer {wanted} within {bound}s: {last}")
    finally:
        page.set_extra_http_headers({})


@pytest.fixture(scope="session")
def admin(browser):
    """the page of the first member of n8n-admins, the owner of n8n"""
    context = browser.new_context()
    page = context.new_page()
    page.set_default_timeout(60_000)
    sign_in(page, ADMIN)
    in_editor(page)
    yield page
    context.close()
