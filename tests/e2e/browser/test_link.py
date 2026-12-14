"""The account of n8n from before the sign-in through the proxy, and n8n-users.

run-e2e.sh runs these tests in three steps, with the commands of n8n-users in
the container of n8n between them:

1. after test_sign_in.py, which made the owner:
   test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it
2. after `n8n-users link before-proxy@e2e.example n8n-linked`:
   test_another_user_with_the_email_is_refused_and_the_link_waits,
   test_the_linked_user_signs_in_to_the_account_with_its_workflow,
   test_the_sign_in_form_of_n8n_refuses_the_linked_account,
   test_the_other_user_then_meets_the_account_of_another_user
3. after `n8n-users unlink before-proxy@e2e.example`:
   test_after_unlink_the_account_is_refused_again

The account has the email before-proxy@e2e.example. At Authentik, n8n-linked
has another email and n8n-impostor has the email of the account; n8n-linked
signs in only after the link, as before it the sign-in would make a new
account for its own email."""
from urllib.parse import parse_qs, urlparse

import requests

from conftest import DIRECT, IMPOSTOR, LINKED, current_user, expect_denied, in_editor, rest, sign_in

ACCOUNT = "before-proxy@e2e.example"
# the password of the account that the sign-in form of n8n uses before the proxy
LOCAL_PASSWORD = "Local-Passw0rd-of-the-e2e-test"
WORKFLOW = "e2e workflow from before the proxy"


def link_refusal(account):
    return (
        f"The n8n account {ACCOUNT} belongs to no user of the identity provider yet. "
        f"An administrator of n8n links it to {account['username']} with the command "
        f"n8n-users link {ACCOUNT} {account['username']} in the container of n8n."
    )


def test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it(admin, new_page):
    # the owner invites the account, which accepts with a password and signs in with the sign-in form of n8n, directly
    invited = rest(admin, "/rest/invitations", "POST", [{"email": ACCOUNT, "role": "global:member"}])
    assert invited["status"] == 200, invited
    token = parse_qs(urlparse(invited["json"]["data"][0]["user"]["inviteAcceptUrl"]).query)["token"][0]
    accepted = requests.post(
        f"{DIRECT}/rest/invitations/accept",
        json={"token": token, "firstName": "Lina", "lastName": "Local", "password": LOCAL_PASSWORD},
        timeout=30,
    )
    assert accepted.status_code == 200, accepted.text[:300]
    local = requests.Session()
    signed_in = local.post(f"{DIRECT}/rest/login", json={"emailOrLdapLoginId": ACCOUNT, "password": LOCAL_PASSWORD}, timeout=30)
    assert signed_in.status_code == 200, signed_in.text[:300]
    workflow = {"name": WORKFLOW, "nodes": [], "connections": {}, "settings": {}, "active": False}
    created = local.post(f"{DIRECT}/rest/workflows", json=workflow, timeout=30)
    assert created.status_code == 200, created.text[:300]

    # through the proxy, the user with the email of the account gets no session of it
    page = new_page()
    sign_in(page, IMPOSTOR)
    expect_denied(page, link_refusal(IMPOSTOR))
    assert rest(page, "/rest/login")["status"] == 403


def test_another_user_with_the_email_is_refused_and_the_link_waits(admin, new_page):
    page = new_page()
    sign_in(page, IMPOSTOR)
    expect_denied(page, f"The n8n account {ACCOUNT} waits for the sign-in of {LINKED['username']}, not of {IMPOSTOR['username']}.")


def test_the_linked_user_signs_in_to_the_account_with_its_workflow(admin, new_page):
    page = new_page()
    sign_in(page, LINKED)
    in_editor(page)
    user = current_user(page)
    assert (user["email"], user["firstName"], user["lastName"], user["role"]) == (ACCOUNT, "Lina", "Local", "global:member"), user
    workflows = rest(page, "/rest/workflows")
    assert workflows["status"] == 200, workflows
    assert WORKFLOW in [workflow["name"] for workflow in workflows["json"]["data"]], workflows


def test_the_sign_in_form_of_n8n_refuses_the_linked_account():
    # the same password signed the account in before the link, in the first test of this file
    refused = requests.post(f"{DIRECT}/rest/login", json={"emailOrLdapLoginId": ACCOUNT, "password": LOCAL_PASSWORD}, timeout=30)
    assert refused.status_code == 403, refused.text[:300]
    assert refused.json()["message"] == (
        f"The n8n account {ACCOUNT} belongs to a user of the identity provider, "
        "who signs in through the identity provider, so the sign-in form of n8n refuses it."
    ), refused.text[:300]
    assert "n8n-auth" not in refused.cookies


def test_the_other_user_then_meets_the_account_of_another_user(admin, new_page):
    page = new_page()
    sign_in(page, IMPOSTOR)
    expect_denied(
        page,
        f"The n8n account {ACCOUNT} belongs to another user of the identity provider. "
        "An administrator of n8n finds that user with the command n8n-users list in the container of n8n.",
    )


def test_after_unlink_the_account_is_refused_again(admin, new_page):
    page = new_page()
    sign_in(page, IMPOSTOR)
    expect_denied(page, link_refusal(IMPOSTOR))
    assert rest(page, "/rest/login")["status"] == 403
