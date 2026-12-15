#!/usr/bin/env bash
# End to end: starts the image under test in tests/e2e/docker-compose.yml
# without internet access, behind Traefik with the forward auth of a real
# Authentik outpost, trusts the subnet of the network between Traefik and n8n,
# and runs the browser suite in Chromium, in one of five ranges, each on a
# stack of its own:
#
#   main             the sign-in, the owner, roles, refusals, webhooks, API
#                    keys, the sign-out, n8n-users and the max age of the
#                    sign-in, then identity headers from the Traefik container
#                    and from n8n itself
#   groups           the groups change at Authentik during a session, with
#                    sessions of the outpost of one minute; prints the delays
#                    it measured
#   mutant-network   one image per check of the trusted network, the paths
#                    without a session, the place of the sign-in and the owner
#                    setup, each with one check taken out (tests/e2e/mutant),
#                    on a fresh volume of n8n: the test of that check must fail
#   mutant-accounts  the same for the link of n8n-users, the sign-in form and
#                    the API keys
#   mutant-groups    the same for the end of the API keys at a refused
#                    sign-in, with sessions of the outpost of one minute
#
# Usage: tests/run-e2e.sh [main|groups|mutant-network|mutant-accounts|mutant-groups] [<image>]
#        the image defaults to mwaeckerlin/n8n of the last `npm run build`

set -uo pipefail
TESTS="$(cd "$(dirname "$0")" && pwd)"
source "${TESTS}/owned.sh"
cd "${TESTS}/e2e"

RANGE="${1:-main}"
if [[ ! "${RANGE}" =~ ^(main|groups|mutant-network|mutant-accounts|mutant-groups)$ ]]; then
    echo "usage: tests/run-e2e.sh [main|groups|mutant-network|mutant-accounts|mutant-groups] [<image>]"
    exit 2
fi
START=$(date +%s)

export N8N_E2E_AUTHENTIK_SECRET_KEY="e2e-authentik-secret-key-of-the-test-stack-with-more-than-fifty-characters"
export N8N_E2E_AUTHENTIK_DB_PASSWORD="e2e-authentik-db-password-of-the-test-stack"
export N8N_E2E_USER_PASSWORD="e2e-user-password-of-the-test-stack"
export N8N_E2E_AUTHENTIK_TOKEN="e2e-authentik-api-token-of-the-test-stack"
COMPOSE=(docker compose -f docker-compose.yml)
FAIL=0

# the image under test is never built or pulled here: the build step built it
export E2E_APP_IMAGE="${2:-mwaeckerlin/n8n}"
if ! docker image inspect "${E2E_APP_IMAGE}" > /dev/null 2>&1; then
    if [[ "${E2E_APP_IMAGE}" == mwaeckerlin/n8n ]]; then
        echo "  FAIL  image_exists: ${E2E_APP_IMAGE} is not built, run 'npm run build' first"
    else
        echo "  FAIL  image_exists: ${E2E_APP_IMAGE} is not on this machine, run 'docker pull ${E2E_APP_IMAGE}' first"
    fi
    exit 1
fi

# the test Authentik is the newest release, which GitHub names; the run stops
# when GitHub cannot be read
if ! AUTHENTIK_VERSION=$(node "${TESTS}/authentik-release.mjs"); then
    echo "  FAIL  reads_the_newest_authentik_release"
    exit 1
fi
export AUTHENTIK_VERSION

# the ranges groups and mutant-groups end a session of the outpost after one
# minute, so a change of the groups reaches n8n within the test
[[ "${RANGE}" == groups || "${RANGE}" == mutant-groups ]] && export E2E_TOKEN_VALIDITY="minutes=1"

# every run owns its compose project, its test images and its owner label, so another
# checkout or run is neither stopped nor deprived of its volumes and images
export E2E_OWNER="n8n-e2e-${RANGE}-$$-$(date +%s)"
export COMPOSE_PROJECT_NAME="${E2E_OWNER}" E2E_PROXY_IMAGE="${E2E_OWNER}-proxy" E2E_BROWSER_IMAGE="${E2E_OWNER}-browser" E2E_AUTHENTIK_IMAGE="${E2E_OWNER}-authentik"
# the image under test, and the mutants built from it by mutant_up
E2E_UNDER_TEST="${E2E_APP_IMAGE}"
MUTANT_IMAGES=()

# every container of the project carries this run's owner; a failed listing and a
# container without an owner count as not owned, and the resources stay
owned() { owned_by n8n.e2e-owner "${E2E_OWNER}"; }
stack_down() { "${COMPOSE[@]}" down -v --remove-orphans > /dev/null 2>&1; }
trap 'finish n8n.e2e-owner "${E2E_OWNER}" "${E2E_PROXY_IMAGE}" "${E2E_BROWSER_IMAGE}" "${E2E_AUTHENTIK_IMAGE}" "${MUTANT_IMAGES[@]}"' EXIT
owned || exit 1

# a failed run shows why: the logs of n8n, Traefik, the Authentik server and its worker
show_logs() { "${COMPOSE[@]}" logs --tail 120 n8n proxy authentik authentik-worker; }

echo "==> n8n end to end, range ${RANGE}, with ${E2E_APP_IMAGE} and Authentik ${AUTHENTIK_VERSION}"
# the worker and the server share one image, which compose builds once
"${COMPOSE[@]}" build proxy browser authentik || exit 1
if ! "${COMPOSE[@]}" up -d --no-build authentik-db authentik authentik-worker proxy; then
    show_logs
    exit 1
fi

# the network between Traefik and n8n exists once the proxy runs; n8n trusts its
# subnet, which holds n8n itself as well
SUBNET=$(docker network inspect --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' "${COMPOSE_PROJECT_NAME}_back")
export E2E_TRUSTED_NETWORK="${SUBNET% }"
if [[ -z "${E2E_TRUSTED_NETWORK}" ]]; then
    echo "  FAIL  reads_the_subnet_of_the_proxy_network"
    show_logs
    exit 1
fi
if [[ "${RANGE}" != mutant-* ]] && ! "${COMPOSE[@]}" up -d --no-build n8n; then
    show_logs
    exit 1
fi

browser() { "${COMPOSE[@]}" run --rm browser pytest -v --tb=short -W error -p no:cacheprovider "$@"; }
pass() { echo "  PASS  $1"; }
fail() { echo "  FAIL  $1: ${2:0:500}"; FAIL=1; }

# mutant_up <mutation> [<trusted networks>]: n8n from the image under test
# with the check <mutation> taken out (tests/e2e/mutant), on a fresh volume,
# healthy before the tests start
mutant_up() {
    local image="${E2E_OWNER}-mutant-$1"
    MUTANT_IMAGES+=("${image}")
    echo "==> mutant $1"
    docker build --quiet --label "n8n.e2e-owner=${E2E_OWNER}" --build-arg "E2E_APP_IMAGE=${E2E_UNDER_TEST}" --build-arg "MUTATION=$1" -t "${image}" mutant > /dev/null || return 1
    "${COMPOSE[@]}" rm --stop --force n8n > /dev/null 2>&1
    docker volume rm "${COMPOSE_PROJECT_NAME}_data" > /dev/null 2>&1
    export E2E_APP_IMAGE="${image}" E2E_TRUSTED_NETWORK="${2:-${SUBNET% }}"
    "${COMPOSE[@]}" up -d --no-build --wait --wait-timeout 600 n8n
}

# fails_at <mutation> <test> <assertion> <browser tests...>: the browser tests
# on the mutant fail once, at <assertion> in the function <test>, never in a
# fixture, at an earlier step or in another test; --tb=short names the line of
# the test function where it failed
fails_at() {
    local mutation="$1" name="$2" assertion="$3" output
    shift 3
    output=$(browser "$@" 2>&1)
    echo "${output}"
    if grep -q -E "::${name}(\[chromium\])? FAILED" <<< "${output}" && grep -q -E "=+ 1 failed(,| in )" <<< "${output}" \
          && [[ "${output}" == *"in ${name}"$'\n'"    ${assertion}"$'\n'* ]]; then
        pass "fails_on_the_mutant ${mutation}: ${name}"
    else
        fail "fails_on_the_mutant ${mutation}: ${name}" "the tests did not fail once, at '${assertion}', on the image without the check"
    fi
}

# the step of n8n-users link that the tests of test_link.py expect
users_link() { "${COMPOSE[@]}" exec -T n8n n8n-users link before-proxy@e2e.example n8n-linked > /dev/null 2>&1; }

# a request from the Traefik container to n8n, with the identity headers of a
# member of n8n-members; busybox wget prints the status line of an error
from_proxy() {
    local path="$1" email="$2" uid="$3"
    "${COMPOSE[@]}" exec -T proxy wget -S -q -O - \
        --header "X-authentik-username: n8n-check" --header "X-authentik-email: ${email}" \
        --header "X-authentik-uid: ${uid}" --header "X-authentik-groups: n8n-members" \
        "http://n8n-back:5678${path}" 2>&1
}

# the public API, which n8n serves behind its API key, checks the groups of the
# identity from the proxy and signs in nobody
check_public_api() {
    PUBLIC_API=$(from_proxy /api/v1/workflows check@e2e.example uid-check)
    grep -q '401 Unauthorized' <<< "${PUBLIC_API}" && ! grep -q -i 'set-cookie: n8n-auth=' <<< "${PUBLIC_API}"
}

# a workflow of n8n that calls n8n on its address in the trusted network comes
# from n8n itself and gets no session, with the identity that signs in from the proxy
check_ignores_self() {
    FROM_ITSELF=$("${COMPOSE[@]}" exec -T n8n node -e \
        "fetch('http://n8n-back:5678/rest/login', { headers: { 'X-authentik-username': 'n8n-check', 'X-authentik-email': 'check@e2e.example', 'X-authentik-uid': 'uid-check', 'X-authentik-groups': 'n8n-members' } }).then(r => console.log(r.status))" 2>&1)
    [[ "${FROM_ITSELF}" == "401" ]]
}

# the whole log first: grep -q stops at the first line, the logs command then
# dies on a closed pipe, and pipefail would count the match as a failure
n8n_log() { "${COMPOSE[@]}" logs n8n; }

case "${RANGE}" in
main)
    # test_before_owner.py runs on the fresh volume, before any account reaches
    # n8n; the first test of test_sign_in.py then makes the owner. Two runs,
    # because pytest moves a test without the browser of pytest-playwright
    # behind the tests with it
    browser test_before_owner.py || FAIL=1
    browser test_sign_in.py || FAIL=1

    if grep -q -F "n8n-auth: signs in requests from ${E2E_TRUSTED_NETWORK} that carry the header x-authentik-username" <<< "$(n8n_log)"; then
        pass names_the_trusted_network_and_the_user_header
    else
        fail names_the_trusted_network_and_the_user_header "the start did not report the sign-in through the proxy"
    fi

    # the account from before the proxy, n8n-users link, list and unlink
    browser test_link.py::test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it || FAIL=1
    LINK=$("${COMPOSE[@]}" exec -T n8n n8n-users link before-proxy@e2e.example n8n-linked 2>&1)
    if [[ "${LINK}" == "n8n-users: the next sign-in through the proxy of n8n-linked until "*" links the account before-proxy@e2e.example to that user of the identity provider" ]]; then
        pass users_link_names_the_user_of_the_next_sign_in
    else
        fail users_link_names_the_user_of_the_next_sign_in "${LINK}"
    fi
    browser test_link.py::test_another_user_with_the_email_is_refused_and_the_link_waits \
        test_link.py::test_the_linked_user_signs_in_to_the_account_with_its_workflow \
        test_link.py::test_the_sign_in_form_of_n8n_refuses_the_linked_account \
        test_link.py::test_the_other_user_then_meets_the_account_of_another_user || FAIL=1
    LIST=$("${COMPOSE[@]}" exec -T n8n n8n-users list 2>&1)
    LINKED_LINE=$(grep -F "before-proxy@e2e.example" <<< "${LIST}")
    IFS=$'\t' read -r LINKED_EMAIL LINKED_ROLE LINKED_UID LINKED_LINK LINKED_SIGN_IN <<< "${LINKED_LINE}"
    if [[ "${LIST}" == "email"$'\t'"role"$'\t'"identity_provider_user_id"$'\t'"link"$'\t'"last_sign_in_through_the_proxy"* \
          && "${LINKED_EMAIL}" == before-proxy@e2e.example && "${LINKED_ROLE}" == global:member && -n "${LINKED_UID}" && "${LINKED_UID}" != - \
          && "${LINKED_LINK}" == - && "${LINKED_SIGN_IN}" =~ ^20[0-9-]+T ]]; then
        pass users_list_names_the_user_id_of_the_linked_account
    else
        fail users_list_names_the_user_id_of_the_linked_account "${LIST}"
    fi
    UNLINK=$("${COMPOSE[@]}" exec -T n8n n8n-users unlink before-proxy@e2e.example 2>&1)
    if [[ "${UNLINK}" == "n8n-users: before-proxy@e2e.example belongs to no user of the identity provider now, and its API keys and MCP tokens stop working; n8n-users link names the user of its next sign-in" ]]; then
        pass users_unlink_removes_the_user_id
    else
        fail users_unlink_removes_the_user_id "${UNLINK}"
    fi
    browser test_link.py::test_after_unlink_the_account_is_refused_again || FAIL=1

    # the last sign-in of n8n-member nine hours back, past the max age of 8h
    AGED=$("${COMPOSE[@]}" exec -T n8n node - member@e2e.example 9 < age.cjs 2>&1)
    if [[ "${AGED}" == "moved the last sign-in of member@e2e.example through the proxy to "* ]]; then
        pass moves_the_last_sign_in_past_the_max_age
    else
        fail moves_the_last_sign_in_past_the_max_age "${AGED}"
    fi
    browser test_keys.py || FAIL=1

    FROM_PROXY=$(from_proxy /rest/login check@e2e.example uid-check)
    if grep -q '"email":"check@e2e.example"' <<< "${FROM_PROXY}" && grep -q -i 'set-cookie: n8n-auth=' <<< "${FROM_PROXY}"; then
        pass signs_in_the_identity_headers_from_the_proxy
    else
        fail signs_in_the_identity_headers_from_the_proxy "${FROM_PROXY}"
    fi

    # an account belongs to the user ID it was created with; its email with
    # another user ID gets no session
    OWNED=$(from_proxy /rest/login taken@e2e.example uid-taken)
    TAKEOVER=$(from_proxy /rest/login taken@e2e.example uid-check-2)
    if ! grep -q '"email":"taken@e2e.example"' <<< "${OWNED}"; then
        fail refuses_the_email_of_an_account_with_another_user_id "the first sign-in of taken@e2e.example made no account: ${OWNED}"
    elif grep -q '403 Forbidden' <<< "${TAKEOVER}" && ! grep -q -i 'set-cookie: n8n-auth=' <<< "${TAKEOVER}"; then
        pass refuses_the_email_of_an_account_with_another_user_id
    else
        fail refuses_the_email_of_an_account_with_another_user_id "${TAKEOVER}"
    fi

    if check_public_api; then pass signs_in_nobody_on_the_public_api; else fail signs_in_nobody_on_the_public_api "${PUBLIC_API}"; fi
    if check_ignores_self; then pass ignores_the_identity_headers_n8n_sends_to_itself; else fail ignores_the_identity_headers_n8n_sends_to_itself "${FROM_ITSELF}"; fi
    ;;
groups)
    # -s prints the delays the tests measured
    browser -s test_group_changes.py || FAIL=1
    ;;
mutant-network)
    # the checks from the Traefik container and from n8n itself need the owner, as in the range main
    OWNER=test_sign_in.py::test_the_first_member_of_the_admin_group_lands_in_the_editor_as_owner
    if mutant_up self && browser "${OWNER}"; then
        check_ignores_self
        if [[ "${FROM_ITSELF}" == 200 ]]; then
            pass "fails_on_the_mutant self: ignores_the_identity_headers_n8n_sends_to_itself"
        else
            fail "fails_on_the_mutant self: ignores_the_identity_headers_n8n_sends_to_itself" "n8n answered its own identity headers with ${FROM_ITSELF}, not with the session of 200"
        fi
    else
        fail "fails_on_the_mutant self" "the mutant or its owner did not start"
    fi
    if mutant_up sessionless && browser "${OWNER}"; then
        check_public_api
        if grep -q -i 'set-cookie: n8n-auth=' <<< "${PUBLIC_API}"; then
            pass "fails_on_the_mutant sessionless: signs_in_nobody_on_the_public_api"
        else
            fail "fails_on_the_mutant sessionless: signs_in_nobody_on_the_public_api" "the public API issued no cookie: ${PUBLIC_API}"
        fi
    else
        fail "fails_on_the_mutant sessionless" "the mutant or its owner did not start"
    fi
    # the refusal of a network of every address needs that network
    if mutant_up any-network "0.0.0.0/0,::/0"; then
        fails_at any-network test_identity_headers_from_outside_the_trusted_network_sign_in_nobody 'assert direct.status_code == 401, direct.text[:300]' \
            test_sign_in.py::test_identity_headers_from_outside_the_trusted_network_sign_in_nobody
    else
        fail "fails_on_the_mutant any-network" "the mutant did not start"
    fi
    # before the cookie parser of n8n the sign-in reads neither the session nor
    # the mark of the sign-out. The tests of the webhooks pass on this mutant:
    # n8n routes its webhooks before its cookie parser, and the sign-in passes
    # the paths of the webhooks on wherever it sits
    if mutant_up first; then
        fails_at first test_the_sign_out_of_n8n_signs_out_at_the_outpost 'expect(page).to_have_url(AT_AUTHENTIK)' \
            test_sign_in.py::test_the_sign_out_of_n8n_signs_out_at_the_outpost
    else
        fail "fails_on_the_mutant first" "the mutant did not start"
    fi
    if mutant_up owner-setup; then
        fails_at owner-setup test_the_owner_setup_of_n8n_is_closed 'assert setup.status_code == 403, f"{path}: {setup.text[:300]}"' \
            test_before_owner.py::test_the_owner_setup_of_n8n_is_closed
    else
        fail "fails_on_the_mutant owner-setup" "the mutant did not start"
    fi
    ;;
mutant-accounts)
    if mutant_up link-refusal; then
        fails_at link-refusal test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it 'expect_denied(page, link_refusal(IMPOSTOR))' \
            test_link.py::test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it
    else
        fail "fails_on_the_mutant link-refusal" "the mutant did not start"
    fi
    # the account from before the proxy, linked and signed in through the proxy, as in the range main
    if mutant_up sign-in-form && browser test_link.py::test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it && users_link; then
        fails_at sign-in-form test_the_sign_in_form_of_n8n_refuses_the_linked_account 'assert refused.status_code == 403, refused.text[:300]' \
            test_link.py::test_the_linked_user_signs_in_to_the_account_with_its_workflow test_link.py::test_the_sign_in_form_of_n8n_refuses_the_linked_account
    else
        fail "fails_on_the_mutant sign-in-form" "the mutant, the account from before the proxy or its link did not start"
    fi
    # the API key of n8n-member, and his last sign-in moved past the max age, as in the range main
    if mutant_up key-refusal && browser test_sign_in.py::test_an_api_key_works_from_outside_the_trusted_network_after_a_sign_in_through_the_proxy \
          && "${COMPOSE[@]}" exec -T n8n node - member@e2e.example 9 < age.cjs; then
        fails_at key-refusal test_an_api_key_is_refused_once_the_last_sign_in_of_its_owner_is_older_than_the_max_age 'assert status == 401, text' \
            test_keys.py::test_an_api_key_is_refused_once_the_last_sign_in_of_its_owner_is_older_than_the_max_age
    else
        fail "fails_on_the_mutant key-refusal" "the mutant, the API key or the move of the last sign-in did not start"
    fi
    ;;
mutant-groups)
    if mutant_up revoke; then
        fails_at revoke test_a_member_removed_from_the_member_group_loses_n8n_and_his_api_key_and_gets_both_back 'assert status == 401, text' \
            test_group_changes.py::test_a_member_removed_from_the_member_group_loses_n8n_and_his_api_key_and_gets_both_back
    else
        fail "fails_on_the_mutant revoke" "the mutant did not start"
    fi
    ;;
esac

echo "==> range ${RANGE} took $(( $(date +%s) - START )) s"
if [[ ${FAIL} -ne 0 ]]; then
    show_logs
    exit 1
fi
echo "==> n8n end to end, range ${RANGE}, with ${E2E_UNDER_TEST}: green"
