"""Phase 1 of the browser suite: n8n has no owner yet.

run-e2e.sh runs this file before test_sign_in.py, on a fresh volume, so no
account of Authentik has reached n8n yet."""
import requests

from conftest import ADMIN, DIRECT, MEMBER, PASSWORD, expect_denied, identity_headers, setup_pending, sign_in


def test_nobody_claims_the_instance_before_a_member_of_the_admin_group(new_page):
    # the headers of a member of n8n-admins, sent directly from the browser,
    # which lies outside the trusted network: n8n answers as to anybody
    # without a session and keeps its owner setup open
    direct = requests.get(f"{DIRECT}/rest/login", headers=identity_headers(ADMIN), timeout=30)
    assert direct.status_code == 401, direct.text[:300]
    assert setup_pending()

    # a member of n8n-members through the proxy: no account, no owner setup
    page = new_page()
    sign_in(page, MEMBER)
    expect_denied(page, "n8n has no owner yet. A member of n8n-admins signs in first and becomes the owner.")
    assert setup_pending()


def test_the_owner_setup_of_n8n_is_closed():
    # anybody who reaches n8n directly would otherwise make himself its owner with a password of his own
    for path in ("/rest/owner/setup", "/rest/owner/setup/", "/REST/Owner/Setup"):
        setup = requests.post(
            f"{DIRECT}{path}",
            json={"email": "intruder@e2e.example", "firstName": "In", "lastName": "Truder", "password": PASSWORD + "A1"},
            timeout=30,
        )
        assert setup.status_code == 403, f"{path}: {setup.text[:300]}"
        assert setup.json()["message"] == "n8n makes its owner from the first member of n8n-admins who signs in through the proxy, so the owner setup of n8n is closed.", setup.text[:300]
    assert setup_pending()
