#!/usr/bin/env bash
# Image contract of mwaeckerlin/n8n, on the built image:
#   - it runs as the unprivileged user node, never as root, and node cannot
#     change the hook;
#   - the n8n of the image offers every internal the hook uses;
#   - the start of upstream stays, with the hook in EXTERNAL_HOOK_FILES;
#   - the command n8n-users is on the path;
#   - without N8N_AUTH_TRUSTED_NETWORKS the sign-in through a proxy is off;
#   - with the sign-in on, n8n answers 503 until the sign-in is in place, and
#     the health check reports healthy after it;
#   - a hook of n8n.ready that throws stops n8n;
#   - a wrong setting stops the start with a message that names it.
#
# `--pull=never` keeps docker from pulling a published image when the local
# build is missing; that would test the wrong artefact.
#
# Usage: tests/image-contract.sh IMAGE

set -uo pipefail

IMAGE="${1:?usage: tests/image-contract.sh IMAGE}"
OWNER="n8n-image-contract-$$-$(date +%s)"
PASS=0
FAIL=0
declare -a FAILED_NAMES

_pass() { PASS=$((PASS + 1)); echo "  PASS  $1"; }
_fail() { FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); echo "  FAIL  $1: $2"; }

# every container of this run carries its owner label, and only those are removed
cleanup() {
    local ids
    ids=$(docker ps -aq --filter "label=n8n.image-contract-owner=${OWNER}") || return
    [[ -z "${ids}" ]] || docker rm -f ${ids} > /dev/null
}
trap cleanup EXIT

echo "==> Image contract: ${IMAGE}"

if ! docker image inspect "${IMAGE}" > /dev/null 2>&1; then
    _fail "image_exists" "image not built, run 'npm run build' first"
    exit 1
fi
_pass "image_exists"

USER_NAME=$(docker image inspect --format '{{.Config.User}}' "${IMAGE}")
if [[ "${USER_NAME}" == "node" ]]; then
    _pass "runs_as_node"
else
    _fail "runs_as_node" "Config.User is '${USER_NAME}'"
fi

UID_GID=$(docker run --rm --pull=never --label "n8n.image-contract-owner=${OWNER}" --entrypoint id "${IMAGE}" -u 2>&1)
if [[ "${UID_GID}" != "0" && -n "${UID_GID}" ]]; then
    _pass "uid_is_not_root"
else
    _fail "uid_is_not_root" "id -u answers '${UID_GID}'"
fi

if OUTPUT=$(docker run --rm --pull=never --label "n8n.image-contract-owner=${OWNER}" --entrypoint node "${IMAGE}" -e \
    "const fs = require('fs'); for (const f of ['.', 'hook.cjs', 'sign-in.cjs', 'settings.cjs', 'internals.cjs', 'check-internals.cjs', 'keys.cjs', 'users.cjs', 'database.cjs', 'n8n-users.cjs', 'healthcheck.cjs']) { try { fs.accessSync('/opt/n8n-auth/' + f, fs.constants.W_OK); console.log('writable: ' + f); process.exitCode = 1; } catch {} }" 2>&1); then
    _pass "node_cannot_change_the_hook"
else
    _fail "node_cannot_change_the_hook" "${OUTPUT}"
fi

if OUTPUT=$(docker run --rm --pull=never --label "n8n.image-contract-owner=${OWNER}" --entrypoint node "${IMAGE}" /opt/n8n-auth/check-internals.cjs 2>&1) \
   && [[ "${OUTPUT}" == *"offers every internal the sign-in through the proxy and n8n-users use"* ]]; then
    _pass "n8n_offers_the_internals_of_the_hook"
else
    _fail "n8n_offers_the_internals_of_the_hook" "${OUTPUT}"
fi

# the command of the administrator is on the path and names its usage
OUTPUT=$(docker run --rm --pull=never --label "n8n.image-contract-owner=${OWNER}" --entrypoint n8n-users "${IMAGE}" 2>&1)
STATUS=$?
if [[ ${STATUS} -eq 2 && "${OUTPUT}" == "usage: n8n-users list | n8n-users link <email> <username> [--days <n>] | n8n-users unlink <email>" ]]; then
    _pass "n8n_users_names_its_usage"
else
    _fail "n8n_users_names_its_usage" "status ${STATUS}: ${OUTPUT}"
fi

ENTRYPOINT=$(docker image inspect --format '{{json .Config.Entrypoint}}' "${IMAGE}")
UPSTREAM_ENTRYPOINT=$(docker image inspect --format '{{json .Config.Entrypoint}}' n8nio/n8n 2>/dev/null)
if [[ "${ENTRYPOINT}" == '["tini","--","/docker-entrypoint.sh"]' && ( -z "${UPSTREAM_ENTRYPOINT}" || "${ENTRYPOINT}" == "${UPSTREAM_ENTRYPOINT}" ) ]]; then
    _pass "keeps_the_start_of_upstream"
else
    _fail "keeps_the_start_of_upstream" "entrypoint ${ENTRYPOINT}, upstream ${UPSTREAM_ENTRYPOINT}"
fi

ENVIRONMENT=$(docker image inspect --format '{{join .Config.Env "\n"}}' "${IMAGE}")
if grep -qx 'EXTERNAL_HOOK_FILES=/opt/n8n-auth/hook.cjs' <<< "${ENVIRONMENT}"; then
    _pass "loads_the_hook"
else
    _fail "loads_the_hook" "EXTERNAL_HOOK_FILES is not /opt/n8n-auth/hook.cjs"
fi

# n8n migrates its database at the first start; the line of the hook follows
_logs() {
    local name="$1" expected="$2"
    shift 2
    local arguments=() id output
    for variable in "$@"; do arguments+=(-e "${variable}"); done
    id=$(docker run -d --pull=never --label "n8n.image-contract-owner=${OWNER}" "${arguments[@]}" "${IMAGE}") || { _fail "${name}" "the container did not start"; return; }
    # the start writes no event outside its log, so the log is read again every two seconds, at most 300 seconds
    for _ in $(seq 1 150); do
        output=$(docker logs "${id}" 2>&1)
        if [[ "${output}" == *"${expected}"* ]]; then
            _pass "${name}"
            docker rm -f "${id}" > /dev/null
            return
        fi
        [[ "$(docker inspect --format '{{.State.Running}}' "${id}")" == true ]] || break
        sleep 2
    done
    _fail "${name}" "$(docker logs --tail 40 "${id}" 2>&1)"
    docker rm -f "${id}" > /dev/null
}

_logs sign_in_through_a_proxy_is_off_by_default \
    'n8n-auth: N8N_AUTH_TRUSTED_NETWORKS is empty, the sign-in through a proxy is off'

# With the sign-in switched on, the guard answers 503 from the load of the hook
# until its n8n.ready has put the sign-in in place; a hook file before it holds
# n8n.ready back for 45 seconds, so the guard can be seen. Then the health
# check of the image reports healthy and n8n answers. Docker reports no event
# for either, so the state is read again every two seconds, at most 300
# seconds each.
HOLD_HOOK="module.exports = { n8n: { ready: [async () => { await new Promise((resolve) => setTimeout(resolve, 45000)); }] } };"
ASK_N8N="Promise.all(['/rest/settings', '/healthz'].map((path) => fetch('http://127.0.0.1:5678' + path).then(async (answer) => path + ' ' + answer.status + ' ' + (await answer.text()), (error) => path + ' ' + error.message))).then((lines) => console.log(lines.join('\n')))"
GUARD_MESSAGE="n8n starts the sign-in through the proxy and answers once it is in place"
_guard_and_health() {
    local id output="" state=""
    id=$(docker run -d --pull=never --label "n8n.image-contract-owner=${OWNER}" -e N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8 -e "HOLD_HOOK=${HOLD_HOOK}" --entrypoint sh "${IMAGE}" -c \
        'printf "%s\n" "${HOLD_HOOK}" > /tmp/hold-hook.cjs && EXTERNAL_HOOK_FILES="/tmp/hold-hook.cjs:${EXTERNAL_HOOK_FILES}" exec tini -- /docker-entrypoint.sh') \
        || { _fail "answers_503_until_the_sign_in_is_in_place" "the container did not start"; return; }
    for _ in $(seq 1 150); do
        output=$(docker exec "${id}" node -e "${ASK_N8N}" 2>&1)
        [[ "${output}" == *"/rest/settings 503 "*"${GUARD_MESSAGE}"* ]] && break
        [[ "$(docker inspect --format '{{.State.Running}}' "${id}")" == true ]] || break
        sleep 2
    done
    if [[ "${output}" == *"/rest/settings 503 "*"${GUARD_MESSAGE}"* && "${output}" == *"/healthz 200 "* ]]; then
        _pass "answers_503_until_the_sign_in_is_in_place"
    else
        _fail "answers_503_until_the_sign_in_is_in_place" "${output}: $(docker logs --tail 40 "${id}" 2>&1)"
    fi
    for _ in $(seq 1 150); do
        state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no health check{{end}}' "${id}")
        [[ "${state}" == starting ]] || break
        sleep 2
    done
    output=$(docker exec "${id}" node -e "${ASK_N8N}" 2>&1)
    if [[ "${state}" == healthy && "${output}" == *"/rest/settings 200 "* ]]; then
        _pass "reports_healthy_once_the_sign_in_is_in_place"
    else
        _fail "reports_healthy_once_the_sign_in_is_in_place" "health ${state}, ${output}: $(docker logs --tail 40 "${id}" 2>&1)"
    fi
    docker rm -f "${id}" > /dev/null
}
_guard_and_health

# n8n stops when a hook of n8n.ready throws, so it never serves without the
# sign-in the hook puts in place there; a second hook file throws after it
FAILING_HOOK="module.exports = { n8n: { ready: [async () => { throw new Error('the e2e hook of n8n.ready failed'); }] } };"
OUTPUT=$(timeout 300 docker run --rm --pull=never --label "n8n.image-contract-owner=${OWNER}" -e N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8 -e "FAILING_HOOK=${FAILING_HOOK}" --entrypoint sh "${IMAGE}" -c \
    'printf "%s\n" "${FAILING_HOOK}" > /tmp/failing-hook.cjs && EXTERNAL_HOOK_FILES="${EXTERNAL_HOOK_FILES}:/tmp/failing-hook.cjs" exec tini -- /docker-entrypoint.sh' 2>&1)
STATUS=$?
if [[ ${STATUS} -ne 0 && ${STATUS} -ne 124 && "${OUTPUT}" == *"the e2e hook of n8n.ready failed"* ]]; then
    _pass "stops_when_n8n_ready_fails"
else
    _fail "stops_when_n8n_ready_fails" "status ${STATUS}: ${OUTPUT: -2000}"
fi

# Each case: name, expected text, then the environment of the start.
_refuses() {
    local name="$1" expected="$2"
    shift 2
    local arguments=() output status
    for variable in "$@"; do arguments+=(-e "${variable}"); done
    output=$(timeout 300 docker run --rm --pull=never --label "n8n.image-contract-owner=${OWNER}" "${arguments[@]}" "${IMAGE}" 2>&1)
    status=$?
    if [[ ${status} -ne 0 && ${status} -ne 124 && "${output}" == *"${expected}"* ]]; then
        _pass "${name}"
    else
        _fail "${name}" "status ${status}: ${output: -2000}"
    fi
}

_refuses refuses_a_trusted_network_that_is_no_address "invalid N8N_AUTH_TRUSTED_NETWORKS entry 'proxy'" \
    "N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8, proxy"
_refuses refuses_a_header_name_with_a_space 'N8N_AUTH_USER_HEADER is "X User", which is no HTTP header name' \
    "N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8" "N8N_AUTH_USER_HEADER=X User"
_refuses refuses_a_network_of_every_address "N8N_AUTH_TRUSTED_NETWORKS entry '::/0' trusts every address" \
    "N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8, ::/0"
_refuses refuses_an_empty_admin_group "N8N_AUTH_ADMIN_GROUP is empty, so nobody becomes the owner of n8n through the proxy" \
    "N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8" "N8N_AUTH_ADMIN_GROUP="
_refuses refuses_a_max_age_that_is_no_duration 'N8N_AUTH_SIGN_IN_MAX_AGE is "8 hours", which is no duration from 1m to 30d' \
    "N8N_AUTH_TRUSTED_NETWORKS=10.0.0.0/8" "N8N_AUTH_SIGN_IN_MAX_AGE=8 hours"

echo ""
echo "==> Image contract results: ${PASS} passed, ${FAIL} failed"
if [[ ${FAIL} -gt 0 ]]; then
    echo "==> Failed contracts: ${FAILED_NAMES[*]}"
    exit 1
fi
