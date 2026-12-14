"""The range groups: the groups change at Authentik during a session.

run-e2e.sh runs this file on a stack of its own, whose provider gives a
session of the outpost one minute (N8N_E2E_TOKEN_VALIDITY=minutes=1). The
outpost asks Authentik for the groups when a session starts, so a change
reaches n8n at the first request after the session of the outpost ended. Each
test prints the delay it measured, from the change through the API of
Authentik to the first answer of n8n with the new groups."""
import uuid

from conftest import ADMIN, MEMBER, create_api_key, expect_denied, in_editor, public_api, set_membership, sign_in, status_through_proxy

# a session of the outpost lasts one minute, the way through Authentik and
# back takes some seconds more; four minutes leave room for a loaded machine
BOUND = 240


def measured(what, seconds):
    print(f"MEASURED {what}: {seconds:.0f} s", flush=True)


def test_a_member_removed_from_the_member_group_loses_n8n_and_his_api_key_and_gets_both_back(admin, new_page):
    page = new_page()
    sign_in(page, MEMBER)
    in_editor(page)
    key = create_api_key(page, f"e2e {uuid.uuid4()}")
    assert public_api(key)[0] == 200

    set_membership("n8n-members", MEMBER, False)
    seconds, _ = status_through_proxy(page, 403, BOUND)
    measured("removal from n8n-members until n8n refuses n8n-member", seconds)
    # a navigation gets the refusal as a page
    expect_denied(page, "n8n-member is a member of none of the groups that grant access to n8n")
    # the refusal ended the sign-in his API key needs, also from outside the trusted network
    status, text = public_api(key)
    assert status == 401, text

    set_membership("n8n-members", MEMBER, True)
    seconds, back = status_through_proxy(page, 200, BOUND)
    measured("return to n8n-members until n8n signs in n8n-member", seconds)
    assert back.json()["data"]["email"] == MEMBER["email"], back.text()[:300]
    assert back.json()["data"]["role"] == "global:member", back.text()[:300]
    status, text = public_api(key)
    assert status == 200, text


def test_the_owner_outside_the_admin_group_is_refused_and_owns_n8n_again_back_in_it(admin):
    # a navigation, which follows the outpost through Authentik once the session of the outpost ended
    _, start = status_through_proxy(admin, 200, BOUND)
    assert start.json()["data"]["role"] == "global:owner", start.text()[:300]
    # in n8n-members, the owner still passes the groups, and only the admin
    # group decides; in no group, he would get the refusal for a user in no group
    set_membership("n8n-members", ADMIN, True)
    set_membership("n8n-admins", ADMIN, False)
    seconds, _ = status_through_proxy(admin, 403, BOUND)
    measured("removal from n8n-admins until n8n refuses the owner", seconds)
    expect_denied(admin, f"{ADMIN['email']} owns this n8n and signs in only as a member of n8n-admins.")

    set_membership("n8n-admins", ADMIN, True)
    seconds, back = status_through_proxy(admin, 200, BOUND)
    measured("return to n8n-admins until n8n signs in the owner", seconds)
    assert back.json()["data"]["role"] == "global:owner", back.text()[:300]
    set_membership("n8n-members", ADMIN, False)
