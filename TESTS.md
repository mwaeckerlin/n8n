# Tests

Register of all tests, grouped by kind and sorted by the [FEATURES.md](FEATURES.md) number each test covers. The guard `tests/docs-contract.sh` fails when a feature has no test entry here or when any test carries a skip marker.

## Running

The runner `tests/run.mjs` gives each test of the table an ID, runs the npm script `test:<ID>`, records each result with its inputs in `build/test-journal.json`, and stops at no failure. No ID needs another: each end-to-end range starts a stack of its own. Every ID except `docs`, `pipeline`, `owned` and `unit` needs the image `mwaeckerlin/n8n` of `npm run build`.

| Position | ID | Tests | Measured duration |
| --- | --- | --- | --- |
| 1 | `docs` | Docs contract | under 1 s |
| 2 | `pipeline` | Workflow contract | under 1 s |
| 3 | `owned` | Ownership of the end-to-end runner | under 1 s |
| 4 | `unit` | Unit | 1 s |
| 5 | `image` | Image contract | 128 s |
| 6 | `e2e:main` | End-to-end range `main` | 176 s |
| 7 | `e2e:groups` | End-to-end range `groups` | 351 s |
| 8 | `e2e:mutant-network` | End-to-end range `mutant-network` | not measured yet |
| 9 | `e2e:mutant-accounts` | End-to-end range `mutant-accounts` | not measured yet |
| 10 | `e2e:mutant-groups` | End-to-end range `mutant-groups` | not measured yet |

```bash
npm run test:list                   # the IDs and positions
npm test -- --from unit --to image  # a range by ID or position, both ends included
npm run test:resume                 # only the tests that have not passed on their current inputs
npm test                            # the final run of every test
```

Inside an end-to-end range the tests share one stack, and `tests/run-e2e.sh` runs them in the order below; the entry names the tests whose state it needs.

## End-to-end frontend

`tests/run-e2e.sh <range>` starts the image under test in `tests/e2e/docker-compose.yml` on networks without internet access, behind Traefik (`tests/e2e/proxy`) whose forward auth asks the embedded outpost of a real Authentik (`tests/e2e/authentik`, its blueprint copied into its image) with the groups `n8n-admins`, `n8n-members` and `n8n-others`. Traefik lets callers without an account reach `/webhook/open-*` and deletes their identity headers there; every other path of n8n, the other webhooks included, goes through the forward auth. The Authentik server image carries no tag `latest`, so `tests/authentik-release.mjs` reads the newest release from `https://api.github.com/repos/goauthentik/authentik/releases/latest` before the build, with the token in `GITHUB_TOKEN` where the environment holds one, and passes its version to the build argument `AUTHENTIK_VERSION` of `tests/e2e/authentik/Dockerfile`, which has no default; when GitHub cannot be read, the run stops with `reads_the_newest_authentik_release` and the address. n8n trusts the subnet of the network between Traefik and n8n, which holds n8n itself as well. The browser container reaches Traefik, Authentik and n8n directly, from outside that subnet, and runs `tests/e2e/browser` with Playwright and Chromium.
### Range `main`, ID `e2e:main`

- **F3** `tests/e2e/browser/test_before_owner.py` › test_nobody_claims_the_instance_before_a_member_of_the_admin_group — `e2e:main`, needs the fresh volume — the headers of a member of `n8n-admins`, sent directly from the browser container, get 401 from `/rest/login`, and the owner setup stays pending.
- **F5** `tests/e2e/browser/test_before_owner.py` › test_nobody_claims_the_instance_before_a_member_of_the_admin_group — `e2e:main`, needs the fresh volume — before the owner, `n8n-member` signs in at Authentik and gets the page «Access to n8n denied» with «n8n has no owner yet. A member of n8n-admins signs in first and becomes the owner.»; the owner setup stays pending.
- **F17** `tests/e2e/browser/test_before_owner.py` › test_the_owner_setup_of_n8n_is_closed — `e2e:main`, needs the fresh volume — `POST /rest/owner/setup` sent directly, also with a trailing slash and in another case of letters, gets 403 with the message that names `n8n-admins`, and the owner setup stays pending.
- **F2** `tests/e2e/browser/test_sign_in.py` › test_the_first_member_of_the_admin_group_lands_in_the_editor_as_owner — `e2e:main`, needs no owner yet — `n8n-admin` signs in at Authentik and lands in the n8n editor, whose account button shows, on a page that is neither `/signin` nor `/setup` and shows no password field; `/rest/login` names the role `global:owner`, the email and the names of Authentik, and the owner setup is no longer pending.
- **F5** `tests/e2e/browser/test_sign_in.py` › test_the_first_member_of_the_admin_group_lands_in_the_editor_as_owner — `e2e:main`, needs no owner yet — the first member of `n8n-admins` becomes the owner, and n8n never shows its setup page.
- **F4** `tests/e2e/browser/test_sign_in.py` › test_a_member_of_the_member_group_lands_in_the_editor_as_member — `e2e:main`, needs the owner — after the first sign-in of `n8n-member`, `/rest/login` names `member@e2e.example`, first name `Mia` and last name `Member`.
- **F6** `tests/e2e/browser/test_sign_in.py` › test_a_member_of_the_member_group_lands_in_the_editor_as_member — `e2e:main`, needs the owner — `n8n-member` lands in the n8n editor with the role `global:member`.
- **F6** `tests/e2e/browser/test_sign_in.py` › test_a_second_member_of_the_admin_group_is_member_without_the_licence_for_the_admin_role — `e2e:main`, needs the owner — `/rest/settings` reports `enterprise.advancedPermissions` false, and `n8n-admin2` lands with the role `global:member`.
- **F7** `tests/e2e/browser/test_sign_in.py` › test_a_user_in_neither_group_is_refused — `e2e:main`, needs the owner — `n8n-outsider` gets the page «Access to n8n denied» with the message that names the groups `n8n-admins, n8n-members`, no password field, and `/rest/login` answers 403 with the message as JSON.
- **F3** `tests/e2e/browser/test_sign_in.py` › test_groups_the_browser_sends_itself_count_for_nothing — `e2e:main`, needs the owner — the browser of `n8n-outsider` sends `X-authentik-groups: n8n-admins` and `X-authentik-username: n8n-admin` with every request, and still gets the refusal for a user in no group.
- **F3** `tests/e2e/browser/test_sign_in.py` › test_identity_headers_from_outside_the_trusted_network_sign_in_nobody — `e2e:main`, needs the owner — the owner is signed in through the proxy; the headers of the owner and of the member, sent directly, get 401 and no cookie `n8n-auth`.
- **F8** `tests/e2e/browser/test_sign_in.py` › test_webhooks_answer_without_a_session — `e2e:main`, needs the owner — the owner creates and activates a workflow with the webhooks `open-e2e-hook` and `e2e-hook`; once n8n has registered them, which it does after the activation returns, `/webhook/open-e2e-hook` answers 200 «Workflow was started» without a cookie, through the proxy and directly; identity headers on it through the proxy, and on `/webhook/e2e-hook` directly, get 200 and no cookie.
- **F8** `tests/e2e/browser/test_sign_in.py` › test_a_webhook_behind_the_forward_auth_answers_the_signed_in_user_without_a_cookie — `e2e:main`, needs the workflow of test_webhooks_answer_without_a_session — the owner calls `/webhook/e2e-hook` through the forward auth with the session of Authentik: 200 «Workflow was started», no cookie `n8n-auth`, and the session of the owner stays.
- **F16** `tests/e2e/browser/test_sign_in.py` › test_an_api_key_works_from_outside_the_trusted_network_after_a_sign_in_through_the_proxy — `e2e:main`, needs the owner — `n8n-member` signs in through the proxy and creates an API key in n8n; the key gets 200 from `/api/v1/workflows` sent directly, with no cookie `n8n-auth`; an unknown key gets 401.
- **F16** `tests/e2e/browser/test_sign_in.py` › test_an_mcp_key_works_from_outside_the_trusted_network_after_a_sign_in_through_the_proxy — `e2e:main`, needs the owner — the owner turns the MCP server of n8n on with `PATCH /rest/mcp/settings`; `n8n-member` signs in through the proxy and gets his MCP key from `/rest/mcp/api-key`; the request `initialize` with the key on `/mcp-server/http`, sent directly, gets 200 and no cookie `n8n-auth`; an unknown key gets 401.
- **F16** `tests/e2e/browser/test_sign_in.py` › test_the_public_api_through_the_proxy_checks_the_groups_and_issues_no_cookie — `e2e:main`, needs the key of the test before — the key with the session of `n8n-member` through the proxy gets 200 and no cookie; the same key with the session of `n8n-outsider` gets 403 with the message for a user in no group, and no cookie.
- **F18** `tests/e2e/browser/test_sign_in.py` › test_the_sign_out_of_n8n_signs_out_at_the_outpost — `e2e:main`, needs the owner — `n8n-admin2` clicks the sign-out in the menu of the account button and lands at Authentik, with no cookie `n8n-auth`, no cookie `authentik_proxy_*` and no mark of the sign-out left.
- **F18** `tests/e2e/browser/test_sign_in.py` › test_the_sign_in_page_of_n8n_leads_a_signed_in_user_into_the_editor — `e2e:main`, needs the owner — `n8n-member`, signed in at Authentik, loses the cookie `n8n-auth`, opens `/signin` and lands in the editor with his account.
- **F15** `tests/e2e/browser/test_link.py` › test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it — `e2e:main`, needs the owner — the owner invites `before-proxy@e2e.example` in n8n, the invitation is accepted with a password, the account signs in with the sign-in form of n8n directly and creates the workflow «e2e workflow from before the proxy»; `n8n-impostor`, whose email at Authentik is the email of the account, then gets through the proxy the refusal that names the command `n8n-users link before-proxy@e2e.example n8n-impostor`, and `/rest/login` answers 403.
- **F15** `tests/e2e/browser/test_link.py` › test_another_user_with_the_email_is_refused_and_the_link_waits — `e2e:main`, needs the test before and `n8n-users link before-proxy@e2e.example n8n-linked` — `n8n-impostor` gets «The n8n account before-proxy@e2e.example waits for the sign-in of n8n-linked, not of n8n-impostor.».
- **F15** `tests/e2e/browser/test_link.py` › test_the_linked_user_signs_in_to_the_account_with_its_workflow — `e2e:main`, needs the test before — `n8n-linked`, whose email at Authentik is `linked@e2e.example`, signs in through the proxy to the account `before-proxy@e2e.example`, which keeps the names given at the invitation and the role member, and sees the workflow from before the proxy.
- **F20** `tests/e2e/browser/test_link.py` › test_the_sign_in_form_of_n8n_refuses_the_linked_account — `e2e:main`, needs the test before — the sign-in form of n8n, sent directly with the password that signed the account in before the link, gets 403 with the message that the account belongs to a user of the identity provider, and no cookie `n8n-auth`.
- **F13** `tests/e2e/browser/test_link.py` › test_the_other_user_then_meets_the_account_of_another_user — `e2e:main`, needs the test before — `n8n-impostor` now gets «The n8n account before-proxy@e2e.example belongs to another user of the identity provider. An administrator of n8n finds that user with the command n8n-users list in the container of n8n.».
- **F15** `tests/e2e/browser/test_link.py` › test_after_unlink_the_account_is_refused_again — `e2e:main`, needs the test before and `n8n-users unlink before-proxy@e2e.example` — `n8n-impostor` gets the refusal that names the command `n8n-users link` again, and `/rest/login` answers 403.
- **F16** `tests/e2e/browser/test_keys.py` › test_an_api_key_is_refused_once_the_last_sign_in_of_its_owner_is_older_than_the_max_age — `e2e:main`, needs the key of `n8n-member` and `tests/e2e/age.cjs`, which moved his last sign-in through the proxy 9 hours back, past the default of 8 hours — the key sent directly gets 401.
- **F16** `tests/e2e/browser/test_keys.py` › test_an_mcp_key_is_refused_once_the_last_sign_in_of_its_owner_is_older_than_the_max_age — `e2e:main`, needs the MCP key of `n8n-member` and `tests/e2e/age.cjs` — the request `initialize` with the MCP key sent directly gets 401.
- **F16** `tests/e2e/browser/test_keys.py` › test_the_next_sign_in_through_the_proxy_makes_the_api_key_and_the_mcp_key_work_again — `e2e:main`, needs the tests before — after `n8n-member` signed in through the proxy again, the API key and the MCP key sent directly get 200.

The OAuth tokens of the MCP server pass the same check of `app/keys.cjs` as its MCP keys; the unit test of `app/keys.test.cjs` covers them, and no end-to-end test signs a client in through the OAuth flow of n8n.

### Range `groups`, ID `e2e:groups`

The provider of the outpost gets an `access_token_validity` of one minute, and the tests change the groups through the API of Authentik with the token of the blueprint. Each test asks every two seconds, for at most 240 seconds, and prints the measured delay as `MEASURED <change>: <seconds> s`.

- **F6**, **F7**, **F16** `tests/e2e/browser/test_group_changes.py` › test_a_member_removed_from_the_member_group_loses_n8n_and_his_api_key_and_gets_both_back — `e2e:groups`, needs the owner, which its fixture signs in — `n8n-member` creates an API key, which gets 200 directly; taken out of `n8n-members` in Authentik during his session, he gets 403 with the message for a user in no group, and his key gets 401 directly; put back, he gets 200 with the role member, and his key gets 200 again.
- **F6** `tests/e2e/browser/test_group_changes.py` › test_the_owner_outside_the_admin_group_is_refused_and_owns_n8n_again_back_in_it — `e2e:groups`, needs the owner — put into `n8n-members` and taken out of `n8n-admins` during his session, the owner gets the page «Access to n8n denied» with «admin@e2e.example owns this n8n and signs in only as a member of n8n-admins.»; put back, he is owner again.

### Ranges `mutant-network`, `mutant-accounts` and `mutant-groups`

`tests/e2e/mutant` builds one image per check from the image under test, with that check taken out by `mutate.cjs`, named by the build argument `MUTATION`. For each mutant, `tests/run-e2e.sh` starts n8n from that image on a fresh volume, waits until it is healthy, and runs the test of the check, with the tests it needs before it. A browser test must fail once, at the named assertion of its own function, which `--tb=short` shows, never in a fixture, at an earlier step or in another test. n8n trusts the subnet of `back`, except for the mutant `any-network`, which trusts `0.0.0.0/0,::/0`. The range `mutant-groups` gives a session of the outpost one minute, as the range `groups` does.

- **F3** `tests/run-e2e.sh` › fails_on_the_mutant self: ignores_the_identity_headers_n8n_sends_to_itself — `e2e:mutant-network`, needs the owner, which the first test of `test_sign_in.py` makes — with the addresses of the container counted as trusted, the identity headers n8n sends to its own address get 200 in place of 401.
- **F16** `tests/run-e2e.sh` › fails_on_the_mutant sessionless: signs_in_nobody_on_the_public_api — `e2e:mutant-network`, needs the owner — with no path left without a session, the identity headers from the Traefik container on `/api/v1/workflows` get the cookie `n8n-auth`.
- **F3**, **F9** `tests/run-e2e.sh` › fails_on_the_mutant any-network: test_identity_headers_from_outside_the_trusted_network_sign_in_nobody — `e2e:mutant-network`, needs the owner of its fixture — with a network of every address accepted, the headers of `n8n-admin` sent directly reach the sign-in, which answers in place of the 401 of n8n: `assert direct.status_code == 401`.
- **F18** `tests/run-e2e.sh` › fails_on_the_mutant first: test_the_sign_out_of_n8n_signs_out_at_the_outpost — `e2e:mutant-network`, needs the owner of its fixture — with the sign-in first in the router, before the cookie parser of n8n, the sign-in reads no mark of the sign-out, and the sign-in page after the sign-out leads back into the editor in place of the sign-out of the outpost: `expect(page).to_have_url(AT_AUTHENTIK)`. The webhooks of n8n come before its cookie parser, and the sign-in passes their paths on wherever it sits, so the tests of the webhooks pass on this mutant.
- **F17** `tests/run-e2e.sh` › fails_on_the_mutant owner-setup: test_the_owner_setup_of_n8n_is_closed — `e2e:mutant-network`, needs the fresh volume — with the owner setup of n8n open, the caller who reaches n8n directly makes himself its owner: `assert setup.status_code == 403`.
- **F15** `tests/run-e2e.sh` › fails_on_the_mutant link-refusal: test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it — `e2e:mutant-accounts`, needs the owner of its fixture — without the refusal of an account without a link, `n8n-impostor` takes the account with his email: `expect_denied(page, link_refusal(IMPOSTOR))`.
- **F20** `tests/run-e2e.sh` › fails_on_the_mutant sign-in-form: test_the_sign_in_form_of_n8n_refuses_the_linked_account — `e2e:mutant-accounts`, needs the account from before the proxy, `n8n-users link` and the sign-in of `n8n-linked` — with the sign-in form of n8n open for linked accounts, the password signs the account in: `assert refused.status_code == 403`.
- **F16** `tests/run-e2e.sh` › fails_on_the_mutant key-refusal: test_an_api_key_is_refused_once_the_last_sign_in_of_its_owner_is_older_than_the_max_age — `e2e:mutant-accounts`, needs the API key of `n8n-member` and `tests/e2e/age.cjs` — with every API key passing, the key works past the max age: `assert status == 401`.
- **F16** `tests/run-e2e.sh` › fails_on_the_mutant revoke: test_a_member_removed_from_the_member_group_loses_n8n_and_his_api_key_and_gets_both_back — `e2e:mutant-groups`, needs the owner of its fixture — with a refused sign-in leaving the last sign-in in place, the key of the member taken out of `n8n-members` still works: `assert status == 401`.

## End-to-end stack

Checks of `tests/run-e2e.sh` in the range `main`, ID `e2e:main`, after the browser tests named.

- **F2** `tests/run-e2e.sh` › names_the_trusted_network_and_the_user_header — `e2e:main` — the start of n8n logs `n8n-auth: signs in requests from <subnet of back> that carry the header x-authentik-username`.
- **F2** `tests/run-e2e.sh` › signs_in_the_identity_headers_from_the_proxy — `e2e:main`, needs the owner — a request from the Traefik container to n8n with the identity headers of a new member of `n8n-members` gets the cookie `n8n-auth` and `/rest/login` with its email.
- **F3** `tests/run-e2e.sh` › ignores_the_identity_headers_n8n_sends_to_itself — `e2e:main`, needs signs_in_the_identity_headers_from_the_proxy — the same identity from the n8n container to its own address in the trusted network gets 401.
- **F12** `tests/run-e2e.sh` › image_exists — every range — the suite runs against the image the build step built on the newest `n8nio/n8n`, and stops when that image is missing, as it builds and pulls none.
- **F13** `tests/run-e2e.sh` › refuses_the_email_of_an_account_with_another_user_id — `e2e:main`, needs the owner — from the Traefik container, `taken@e2e.example` signs in with the user ID `uid-taken`, which creates its account; the same email with an unknown user ID then gets 403 and no cookie.
- **F15** `tests/run-e2e.sh` › users_link_names_the_user_of_the_next_sign_in — `e2e:main`, needs the first test of `test_link.py` — `n8n-users link before-proxy@e2e.example n8n-linked` in the n8n container names the username, the end of the link and the account.
- **F15** `tests/run-e2e.sh` › users_list_names_the_user_id_of_the_linked_account — `e2e:main`, needs the sign-in of `n8n-linked` — `n8n-users list` prints its header, and for `before-proxy@e2e.example` the role `global:member`, a user ID, no waiting link and the time of the last sign-in.
- **F15** `tests/run-e2e.sh` › users_unlink_removes_the_user_id — `e2e:main`, needs the check before — `n8n-users unlink before-proxy@e2e.example` answers that the account belongs to no user of the identity provider now.
- **F16** `tests/run-e2e.sh` › moves_the_last_sign_in_past_the_max_age — `e2e:main`, needs the key of `n8n-member` — `tests/e2e/age.cjs` in the n8n container moves the last sign-in of `member@e2e.example` 9 hours back.
- **F16** `tests/run-e2e.sh` › signs_in_nobody_on_the_public_api — `e2e:main` — the identity headers of a member of `n8n-members` from the Traefik container on `/api/v1/workflows` pass the check of the groups and get the 401 of n8n for a missing key, and no cookie.

## Image contract

`tests/image-contract.sh` on the built image, ID `image`.

- **F1** `tests/image-contract.sh` › n8n_offers_the_internals_of_the_hook — `image` — `check-internals.cjs`, which the build runs as well, finds every internal of n8n the sign-in uses and names the version of n8n.
- **F1** `tests/image-contract.sh` › keeps_the_start_of_upstream — `image` — the entrypoint is tini with `/docker-entrypoint.sh`, the same as in `n8nio/n8n`.
- **F2** `tests/image-contract.sh` › loads_the_hook — `image` — `EXTERNAL_HOOK_FILES` is `/opt/n8n-auth/hook.cjs`.
- **F9** `tests/image-contract.sh` › refuses_a_trusted_network_that_is_no_address — `image` — with `N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8, proxy` n8n stops and names the entry `proxy`.
- **F9** `tests/image-contract.sh` › refuses_a_network_of_every_address — `image` — with `N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8, ::/0` n8n stops and names the entry `::/0`.
- **F9** `tests/image-contract.sh` › refuses_an_empty_admin_group — `image` — with trusted networks and an empty `N8N_AUTH_ADMIN_GROUP` n8n stops and says that nobody becomes the owner.
- **F9** `tests/image-contract.sh` › refuses_a_header_name_with_a_space — `image` — with `N8N_AUTH_USER_HEADER=X User` n8n stops and names the variable.
- **F9** `tests/image-contract.sh` › refuses_a_max_age_that_is_no_duration — `image` — with `N8N_AUTH_SIGN_IN_MAX_AGE=8 hours` n8n stops and names the value.
- **F10** `tests/image-contract.sh` › sign_in_through_a_proxy_is_off_by_default — `image` — without settings n8n starts and logs that the sign-in through a proxy is off.
- **F11** `tests/image-contract.sh` › runs_as_node, uid_is_not_root — `image` — the configured user is `node` and its uid is not 0.
- **F11** `tests/image-contract.sh` › node_cannot_change_the_hook — `image` — the user `node` can write neither `/opt/n8n-auth` nor a file in it, `n8n-users.cjs` included.
- **F15** `tests/image-contract.sh` › n8n_users_names_its_usage — `image` — `n8n-users` without arguments is on the path, prints its usage and ends with status 2.
- **F17** `tests/image-contract.sh` › answers_503_until_the_sign_in_is_in_place — `image` — with the sign-in on and a hook file before the one of the image that holds `n8n.ready` back for 45 seconds, `/rest/settings` gets 503 with the message of the guard while `/healthz` gets 200.
- **F19** `tests/image-contract.sh` › reports_healthy_once_the_sign_in_is_in_place — `image`, in the container of the check before — the health check of the image turns the container from `starting` to `healthy`, and `/rest/settings` then gets 200.
- **F17**, **F19** `tests/image-contract.sh` › stops_when_n8n_ready_fails — `image` — with the sign-in on and a second hook file whose `n8n.ready` throws, n8n ends with a status other than 0 and prints the error.

## Unit

`npm run test:unit`, ID `unit`, runs the Node.js test runner on the files beside the code. `app/sign-in.test.cjs` runs the middleware, `app/keys.test.cjs` the check of API keys and MCP tokens, `app/users.test.cjs` the command `n8n-users`, and `app/database.test.cjs` the transactions on the settings of the accounts, against services that answer as those of n8n. No unit test needs another.

- **F2** `app/sign-in.test.cjs` › the first member of an admin group becomes the owner and gets the session cookie of n8n — `unit` — n8n issues its cookie without MFA and with the browser ID of the request, the request itself carries it on, and the next request with the cookie gets no new one.
- **F2** `app/sign-in.test.cjs` › the session is bound to the browser ID the editor sends — `unit` — the page without a browser ID gets a cookie bound to none, the first request of the editor with its browser ID a cookie bound to it, which then holds with the same browser ID and without one; another browser ID gets a new cookie.
- **F2** `app/sign-in.test.cjs` › the cookie of another account gets the session of the account the proxy names — `unit`.
- **F2** `app/sign-in.test.cjs` › a checked session passes without a query until the recheck time ends — `unit` — other groups, another cookie, the end of the recheck time, and `0` check again.
- **F2** `app/sign-in.test.cjs` › an error of n8n goes to the error handling of n8n — `unit`.
- **F3** `app/sign-in.test.cjs` › a request without the user header, from outside, from n8n itself or to a webhook passes untouched — `unit` — from an address outside the network, written as IPv4 and as IPv6, from the address of the container and from loopback, without a query to n8n.
- **F3** `app/settings.test.cjs` › only the socket peer in a trusted network counts, never the container itself — `unit`.
- **F3** `app/settings.test.cjs` › the local addresses hold loopback and every interface address — `unit`.
- **F4** `app/sign-in.test.cjs` › with an owner, a new account gets the role of its group, admin only with the licence — `unit` — the names of the account, its hashed random password, and the account and its project created in one transaction.
- **F4** `app/settings.test.cjs` › an email needs one @ and no space, at most 254 characters — `unit`.
- **F4** `app/settings.test.cjs` › the name splits into first and last name, cut to 32 characters, with the username as fallback — `unit`.
- **F4** `app/settings.test.cjs` › header values are trimmed, joined when repeated, and empty counts as missing — `unit`.
- **F4** `app/sign-in.test.cjs` › refusals: another user ID, the owner outside the admin groups, disabled, enforced two-factor, no group, no email, no user ID — `unit` — an email without `@` and an empty email.
- **F5** `app/sign-in.test.cjs` › two first sign-ins at the same moment make one owner — `unit`.
- **F5** `app/sign-in.test.cjs` › an owner that another n8n instance made first turns the sign-in into a new account — `unit`.
- **F5** `app/sign-in.test.cjs` › before the owner, a member is refused, as JSON and as a page — `unit`.
- **F5** `app/sign-in.test.cjs` › an account that n8n cannot find after its owner setup ends in the error handling of n8n — `unit` — no cookie, and the error names the email.
- **F5** `app/settings.test.cjs` › the account decisions — `unit` — without an owner.
- **F6** `app/sign-in.test.cjs` › the role follows the groups at every request — `unit`.
- **F6** `app/sign-in.test.cjs` › refusals: another user ID, the owner outside the admin groups, disabled, enforced two-factor, no group, no email, no user ID — `unit` — the owner and the disabled account.
- **F6** `app/settings.test.cjs` › the groups header splits at the separator, and an admin group wins over a member group — `unit`.
- **F6** `app/settings.test.cjs` › an admin group gives the admin role only with the licence for advanced permissions — `unit`.
- **F7** `app/sign-in.test.cjs` › refusals: another user ID, the owner outside the admin groups, disabled, enforced two-factor, no group, no email, no user ID — `unit` — the user in no group.
- **F7** `app/settings.test.cjs` › the message of a refusal is escaped for the page — `unit`.
- **F8** `app/settings.test.cjs` › webhooks, forms, the MCP trigger and the health check need no session; the public API and the MCP server need a key — `unit` — in any case of letters.
- **F8** `app/sign-in.test.cjs` › a request without the user header, from outside, from n8n itself or to a webhook passes untouched — `unit` — `/webhook/hook`, `/Webhook/hook` and `/healthz/readiness`.
- **F9** `app/settings.test.cjs` › networks, header names and groups come from the environment — `unit`.
- **F9** `app/settings.test.cjs` › an entry that is no address stops the start with a message naming it — `unit`.
- **F9** `app/settings.test.cjs` › a header name with a space or a colon, an empty separator and a wrong recheck time stop the start — `unit`.
- **F9** `app/settings.test.cjs` › with the sign-in on, a network of every address and an empty admin group stop the start — `unit` — `0.0.0.0/0`, `::/0` and `10.0.0.0/0`; an empty admin group without trusted networks is no error.
- **F9**, **F16** `app/settings.test.cjs` › the max age of the sign-in takes a whole number with s, m, h or d, or seconds, from 1m to 30d — `unit` — `1m`, `60`, `90s`, `8h` and `30d` pass; `59s`, `31d`, `0`, an empty value, `1.5h`, `1w` and `8 h` stop the start.
- **F9**, **F18** `app/settings.test.cjs` › the sign-out address is a path or an http address, and empty switches the redirect off — `unit`.
- **F10** `app/settings.test.cjs` › the defaults switch the sign-in off and name the headers of Authentik — `unit` — the max age of 8 hours and the sign-out of the outpost.
- **F13** `app/sign-in.test.cjs` › the account of a user ID stays its account when the email changes at the identity provider — `unit`.
- **F13** `app/sign-in.test.cjs` › refusals: another user ID, the owner outside the admin groups, disabled, enforced two-factor, no group, no email, no user ID — `unit` — the email of an account with another user ID, and no user ID.
- **F13** `app/settings.test.cjs` › the account decisions — `unit` — another user ID is refused.
- **F14** `app/sign-in.test.cjs` › an account with the two-factor authentication of n8n signs in, as the identity provider asks for the second factor — `unit`.
- **F14** `app/sign-in.test.cjs` › refusals: another user ID, the owner outside the admin groups, disabled, enforced two-factor, no group, no email, no user ID — `unit` — n8n that enforces its two-factor authentication.
- **F14** `app/settings.test.cjs` › the account decisions — `unit` — the two-factor authentication of n8n on the account signs in, enforced for everybody it refuses.
- **F15** `app/sign-in.test.cjs` › an existing account without a user ID signs in only through the link that n8n-users link wrote for the username — `unit` — refused without a link, refused for another username, bound for the linked username with the link removed, refused after the link expired.
- **F15** `app/sign-in.test.cjs` › the link of n8n-users link names the account for the username, whatever email the identity provider sends — `unit` — the owner from before the proxy with another email gets the user ID of `ada` and no second account is made; another username with the email of the account gets the refusal of the waiting link.
- **F15** `app/settings.test.cjs` › the account decisions — `unit` — an account without a user ID binds only with a link for the username until the millisecond before its end; another username, an expired link and a link with an unreadable end are refused.
- **F15** `app/users.test.cjs` › the arguments: list, link with its days from 1 to 365, unlink; anything else prints the usage — `unit`.
- **F15** `app/users.test.cjs` › list prints every account with its user ID, its link and its last sign-in through the proxy — `unit`.
- **F15** `app/users.test.cjs` › link writes the link for the username into the account of the email, in any case, and keeps its other settings — `unit` — a second link replaces the first; a username that another account waits for is refused.
- **F15** `app/users.test.cjs` › link changes nothing for an account of a user of the identity provider, and refuses an unknown or ambiguous email — `unit`.
- **F15**, **F16** `app/users.test.cjs` › unlink removes the user ID, a waiting link and the last sign-in, and keeps the other settings — `unit`.
- **F16** `app/settings.test.cjs` › an API key passes only for an account of a user of the identity provider whose last sign-in through the proxy is younger than the max age — `unit` — a sign-in exactly 8 hours ago passes, one millisecond later is refused; a time up to one minute ahead of the clock passes, one millisecond more is refused; no account, a disabled account, no user ID, and a missing or unreadable time of the sign-in are refused, each with its reason; the time is written once a minute, more often for a short max age.
- **F16** `app/sign-in.test.cjs` › a sign-in that passes the groups records its time once a minute, and a refused one ends it — `unit` — a time in the future is written anew; the member without a group and the owner outside the admin groups lose the time.
- **F16** `app/sign-in.test.cjs` › a refused user ID is looked up once per recheck time, and a sign-in that passes again records its time at once — `unit`.
- **F16** `app/sign-in.test.cjs` › the public API and the MCP server from the proxy check the groups and issue no cookie — `unit`.
- **F16** `app/keys.test.cjs` › an API key of the public API passes while its owner signed in through the proxy within the max age — `unit` — a sign-in 1 hour ago passes; a sign-in 9 hours ago, no sign-in, an account without a user ID and a missing account are refused without a user and without a challenge, the log names the account and the reason; a key n8n refuses itself keeps the answer of n8n.
- **F16** `app/keys.test.cjs` › an API key of the MCP server, and the user a grant acts for, pass the same check — `unit` — a refused owner or a refused acting user makes the token invalid; a token n8n does not know stays unknown.
- **F16** `app/keys.test.cjs` › an OAuth token of the MCP server passes while its user signed in through the proxy within the max age — `unit` — a refused user gets the refusal `unknown-subject` of n8n and 401.
- **F16** `app/keys.test.cjs` › the check is put in place once, however often the hook calls it — `unit`.
- **F17** `app/sign-in.test.cjs` › the owner setup of n8n is closed for every caller, whatever path reaches it — `unit` — the controller of n8n answers 403 with the message for `/rest/owner/setup`, with a trailing slash and in another case of letters, and makes no owner; a second call changes nothing.
- **F17** `app/sign-in.test.cjs` › until the sign-in is in place, every request but the health check gets 503 — `unit` — then every request passes.
- **F18** `app/sign-in.test.cjs` › the sign-in page after the sign-out of n8n goes to the sign-out of the identity provider, and otherwise into the editor — `unit` — the sign-out of n8n sets a cookie for 60 seconds; the sign-in page with it and without a session goes to the sign-out of the outpost and clears it; without it, as at a reload, the sign-in page signs in and leads to the page of its parameter `redirect` or the start page; with the address switched off and from outside the trusted network the page passes.
- **F18** `app/sign-in.test.cjs` › the sign-in page leads only to a path of n8n, relative to the path under which the proxy serves n8n — `unit` — another host, a protocol, a backslash, a path without `/` and a space lead to the start page.
- **F19** `app/healthcheck.test.cjs` › the health check asks n8n where n8n listens, on its readiness path — `unit` — the defaults, another port and health path, a listen address of IPv4 and IPv6, and `https` only with a key and a certificate.
- **F20** `app/sign-in.test.cjs` › the sign-in form of n8n refuses an account of a user of the identity provider, after the password matched — `unit` — the error of n8n for 403 with the message that names the email; an account without a user ID and a wrong password, which finds no account, keep the checks of n8n; a second call changes nothing.
- **F15**, **F16** `app/database.test.cjs` › a write of the settings reads the account locked on PostgreSQL, as n8n locks its rows there, and unlocked on SQLite — `unit` — a key set to undefined goes away, null stays, the other settings stay.
- **F15**, **F16** `app/database.test.cjs` › the decision of a write reads the settings of its own read, and no changes write nothing — `unit` — an unknown account ID names the ID.
- **F15** `app/database.test.cjs` › a command of n8n-users locks every account first, then reads and writes in the same transaction — `unit`.

## Workflow contract

- **F12** `tests/pipeline-contract.sh` › test_reads_built_image — `pipeline` — no npm script named `test` or `test:*`, no pre or post script and no script they call with `npm run` builds an image, so the test step of the pipeline tests the image of its build step.
- **F12** `tests/workflow-contract.sh` of `mwaeckerlin/scratch` — the reusable workflow builds the image for `amd64` and `arm64`, runs the test jobs on each and publishes the image only when the tests pass; this repository calls it from `.github/workflows/docker.yml`.
