# n8n

[mwaeckerlin/n8n] runs [n8n] of the upstream image, and signs users in through the identity provider in front of it, such as an Authentik outpost behind Traefik.

A user who signed in at the identity provider opens n8n and lands in the editor, without the sign-in form of n8n and without its owner setup. n8n creates the account at the first sign-in, and the groups of the identity provider decide its role. Webhooks keep answering callers without an account.

All features are listed in [FEATURES.md](FEATURES.md), all tests in [TESTS.md](TESTS.md).

The image is built `FROM n8nio/n8n:latest`, the newest upstream image, unpinned: the upstream image with its nodes, its editor and its task runners is what this image delivers, so it is the one base image of this family that does not come from `mwaeckerlin/*`. It keeps the Alpine base, the user `node` and the start of upstream, and adds the sign-in as an [external hook] of n8n.

## Administration

### Installation

A Swarm stack behind Traefik, with the forward auth of an Authentik outpost reachable as `authentik-outpost:9000`:

```yaml
services:
  n8n:
    image: mwaeckerlin/n8n
    environment:
      N8N_AUTH_TRUSTED_NETWORKS: 10.20.30.0/24
      N8N_AUTH_ADMIN_GROUP: n8n Admins
      N8N_AUTH_MEMBER_GROUP: n8n Users
      N8N_HOST: n8n.example.com
      N8N_PROTOCOL: https
      WEBHOOK_URL: https://n8n.example.com/
      N8N_PROXY_HOPS: "1"
      N8N_ENCRYPTION_KEY_FILE: /run/secrets/n8n_encryption_key
    secrets:
      - n8n_encryption_key
    volumes:
      - data:/home/node/.n8n
    networks:
      - traefik-n8n
    deploy:
      labels:
        traefik.enable: "true"
        traefik.http.services.n8n.loadbalancer.server.port: "5678"
        traefik.http.middlewares.n8n-authentik.forwardauth.address: http://authentik-outpost:9000/outpost.goauthentik.io/auth/traefik
        traefik.http.middlewares.n8n-authentik.forwardauth.trustForwardHeader: "true"
        traefik.http.middlewares.n8n-authentik.forwardauth.authResponseHeaders: X-authentik-username,X-authentik-groups,X-authentik-email,X-authentik-name,X-authentik-uid
        traefik.http.routers.n8n.rule: Host(`n8n.example.com`)
        traefik.http.routers.n8n.middlewares: n8n-authentik
        traefik.http.middlewares.n8n-no-identity.headers.customrequestheaders.X-authentik-username: ""
        traefik.http.middlewares.n8n-no-identity.headers.customrequestheaders.X-authentik-groups: ""
        traefik.http.middlewares.n8n-no-identity.headers.customrequestheaders.X-authentik-email: ""
        traefik.http.middlewares.n8n-no-identity.headers.customrequestheaders.X-authentik-name: ""
        traefik.http.middlewares.n8n-no-identity.headers.customrequestheaders.X-authentik-uid: ""
        traefik.http.routers.n8n-webhook.rule: Host(`n8n.example.com`) && PathPrefix(`/webhook/`)
        traefik.http.routers.n8n-webhook.middlewares: n8n-no-identity
secrets:
  n8n_encryption_key:
    external: true
volumes:
  data:
networks:
  # Traefik and n8n alone; n8n trusts its subnet
  traefik-n8n:
    driver: overlay
    ipam:
      config:
        - subnet: 10.20.30.0/24
```

Traefik joins `traefik-n8n` as its second network. The router of the outpost for `/outpost.goauthentik.io/` belongs to the outpost and stays as Authentik documents it. In Authentik, the application of n8n gets a proxy provider in the mode «Forward auth (single application)» with the external host `https://n8n.example.com`, and the outpost serves that provider.

The router `n8n-webhook` lets callers without an account reach the webhooks of n8n and deletes the identity headers they send. Forms (`/form/`) and waiting webhooks (`/webhook-waiting/`) get the same kind of router where callers without an account use them. Without such a router, webhooks stay behind the forward auth: the outpost hands the identity headers of the signed-in user to n8n with the call, and n8n answers the webhook as it answers any webhook, without a session and without its cookie.

On the first visit, the first member of `N8N_AUTH_ADMIN_GROUP` becomes the owner of n8n. A member of `N8N_AUTH_MEMBER_GROUP` who comes earlier is refused until then. The owner setup of n8n itself, `POST /rest/owner/setup`, answers 403 to every caller on every path that reaches it, so nobody who reaches n8n directly makes himself its owner with a password of his own.

An n8n that already holds accounts, such as an owner with workflows made with the sign-in form of n8n, needs one command per account before its users sign in through the proxy; [Accounts from before the proxy](#accounts-from-before-the-proxy) describes it.

[docker-compose.yml](docker-compose.yml) starts the image without the proxy on `http://localhost:8678`, with the sign-in form of n8n: `npm start`. `BIND_ADDRESS`, default `127.0.0.1`, and `PORT`, default `8678`, set the address and port it publishes.

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `N8N_AUTH_TRUSTED_NETWORKS` | *(empty)* | Addresses and networks of the proxy in front, IPv4 or IPv6 with an optional prefix length, separated by commas or spaces; empty switches the sign-in through a proxy off |
| `N8N_AUTH_USER_HEADER` | `X-authentik-username` | Header with the username; a request from a trusted proxy that carries it is signed in |
| `N8N_AUTH_EMAIL_HEADER` | `X-authentik-email` | Header with the email that finds or creates the account of n8n |
| `N8N_AUTH_NAME_HEADER` | `X-authentik-name` | Header with the full name: the first word becomes the first name, the rest the last name |
| `N8N_AUTH_GROUPS_HEADER` | `X-authentik-groups` | Header with the groups of the user |
| `N8N_AUTH_UID_HEADER` | `X-authentik-uid` | Header with the user ID of the identity provider, which stays when the email changes; an account belongs to the user ID it was created for or linked to with `n8n-users link` |
| `N8N_AUTH_GROUPS_SEPARATOR` | `\|` | Separator of the groups in that header, as the Authentik outpost writes them |
| `N8N_AUTH_ADMIN_GROUP` | `authentik Admins` | Groups whose members get the global role admin, comma-separated; the first member of these groups to sign in becomes the owner; empty stops the start while the sign-in is on |
| `N8N_AUTH_MEMBER_GROUP` | *(empty)* | Groups whose members get the global role member, comma-separated |
| `N8N_AUTH_RECHECK_SECONDS` | `10` | Seconds after which a session that arrives with the same identity headers is checked against the account again; `0` checks every request |
| `N8N_AUTH_SIGN_IN_MAX_AGE` | `8h` | How long the API keys and MCP tokens of an account work after its last sign-in through the proxy that passed the groups: a whole number with `s`, `m`, `h` or `d`, or seconds, from `1m` to `30d` |
| `N8N_AUTH_SIGN_OUT_URL` | `/outpost.goauthentik.io/sign_out` | Address the sign-out of n8n leads to, the sign-out of the Authentik outpost by default: a path of the host of n8n or an `http` or `https` address; empty shows the sign-in page of n8n after the sign-out |

Every other setting is an environment variable of n8n ([environment variables]); n8n reads each of them from a file as well, named in the variable with the suffix `_FILE`, such as `N8N_ENCRYPTION_KEY_FILE`. `EXTERNAL_HOOK_FILES` is set by the image and loads the sign-in; a deployment that sets it keeps `/opt/n8n-auth/hook.cjs` in its list. A deployment that replaces the entrypoint keeps the start of `n8n start`, and the image setting stays in force.

A wrong value stops n8n at the start with a message that names it:

- `invalid N8N_AUTH_TRUSTED_NETWORKS entry '<entry>': it must be an IPv4 or IPv6 address with an optional prefix length`, for a host name, a port or a prefix length too long for its family;
- `N8N_AUTH_TRUSTED_NETWORKS entry '<entry>' trusts every address, so every caller could sign in as any user; it names the network of the proxy alone`, for the prefix length `0`, such as `0.0.0.0/0` or `::/0`;
- `N8N_AUTH_ADMIN_GROUP is empty, so nobody becomes the owner of n8n through the proxy and the owner cannot sign in`;
- `<variable> is "<value>", which is no HTTP header name`, for a header name with a space or a colon;
- `N8N_AUTH_GROUPS_SEPARATOR is empty`;
- `N8N_AUTH_RECHECK_SECONDS is "<value>", which is no whole number of seconds`;
- `N8N_AUTH_SIGN_IN_MAX_AGE is "<value>", which is no duration from 1m to 30d: a whole number with s, m, h or d, or seconds`;
- `N8N_AUTH_SIGN_OUT_URL is "<value>", which is neither a path starting with / nor an http or https address`.

### Trusted network

n8n trusts the address of the connection that reaches it, the socket peer, and never `X-Forwarded-For`. Behind Traefik that is the address of the Traefik container in the network it shares with n8n. Every process that connects from an address in `N8N_AUTH_TRUSTED_NETWORKS` can sign in as any user by sending the headers, so the trusted addresses are those of Traefik alone:

- Traefik and n8n share a network of their own with a fixed subnet, as `traefik-n8n` in the installation above, and no other container joins it, the task runners of n8n included, whose code nodes could call n8n.
- n8n publishes no port on that network. On a Docker bridge network, the host connects from the gateway address of the network, which lies in its subnet, and so do connections through a published port; there `N8N_AUTH_TRUSTED_NETWORKS` names the fixed address of Traefik (`ipv4_address`) instead of the subnet.
- The addresses of the n8n container itself and loopback never count as trusted, so a workflow that calls n8n on its own address signs in nobody.

Traefik replaces a header of the request with the one of the outpost only where `authResponseHeaders` names it, so `authResponseHeaders` names every header of `N8N_AUTH_USER_HEADER`, `N8N_AUTH_EMAIL_HEADER`, `N8N_AUTH_NAME_HEADER`, `N8N_AUTH_GROUPS_HEADER` and `N8N_AUTH_UID_HEADER`; a header it lacks reaches n8n as the browser sent it. Every router of Traefik to n8n without the forward auth deletes these headers, as `n8n-no-identity` does above. n8n itself ignores identity headers on webhooks, test and waiting webhooks, forms, agent webhooks, the MCP trigger and `/healthz`, which n8n serves without a session. On the public API (`/api/`) and the MCP server (`/mcp-server/`), the identity headers of the proxy get the check of the groups and no cookie; [API keys and MCP tokens](#api-keys-and-mcp-tokens) describes it.

### Accounts and roles

A user without an account in n8n gets one at the first sign-in, with the email, first name and last name of the identity provider, a random password nobody knows, and its personal project. The account belongs to the user ID of `N8N_AUTH_UID_HEADER`. n8n finds the account by that user ID first, so a user who changed the email at the identity provider keeps the account; a user ID without an account takes the account that `n8n-users link` named for its username, and otherwise looks for an account with its email. A sign-in with the email of an account that belongs to another user ID is refused with «The n8n account <email> belongs to another user of the identity provider. An administrator of n8n finds that user with the command n8n-users list in the container of n8n.», such as a user who changed the email at the identity provider to the email of someone else. The role follows the groups at every request:

- a member of `N8N_AUTH_ADMIN_GROUP` gets the global role admin where n8n holds the licence for advanced permissions, and the role member without it;
- a member of `N8N_AUTH_MEMBER_GROUP` gets the role member;
- anybody else gets the page «Access to n8n denied», with the groups that grant access, and HTTP status 403.

The community edition of n8n holds no licence for advanced permissions, and n8n refuses the role admin without it: `UserService.inviteUser` refuses `global:admin` unless `License.isAdvancedPermissionsLicensed()`, and the route that changes a role, `PATCH /rest/users/:id/role`, carries `@Licensed('feat:advancedPermissions')`. The image follows that rule. In the community edition the owner administers n8n, and every other member of the admin groups works as a member.

The owner keeps the role owner as long as it is a member of an admin group, and is refused otherwise. A disabled account is refused. Before the owner exists, every user who is not in an admin group is refused with «n8n has no owner yet. A member of <admin groups> signs in first and becomes the owner.»

### Accounts from before the proxy

An account that n8n holds without a user ID of the identity provider, such as the owner made with the sign-in form of n8n before the switch to the proxy, or a user invited by email, is refused at the sign-in through the proxy until an administrator of n8n links it:

```bash
docker exec <container of n8n> n8n-users link owner@example.com owner-username
```

The link names the email of the n8n account and the username at the identity provider. The next sign-in through the proxy of that username, within 7 days, gives the account the user ID of that user, and from then on the account belongs to it with its workflows, credentials and API keys. The email of the user at the identity provider may differ from the email of the account; the account keeps its email. A sign-in with the email of the account and another username is refused and leaves the link waiting. Without the link, the sign-in with the email of the account is refused with «The n8n account <email> belongs to no user of the identity provider yet. An administrator of n8n links it to <username> with the command n8n-users link <email> <username> in the container of n8n.»

For an n8n with an owner and workflows from before, the owner's account is linked before the sign-in through the proxy is switched on: `n8n-users link <email of the owner> <username of the owner at Authentik>`, then the owner signs in through the proxy once. Until then the API keys of that account stay refused as well. Where the email at Authentik differs from the email of the account, the link comes before the first sign-in through the proxy of that user, because that sign-in finds no account with its email and creates a new, empty account for the user; the administrator then removes that new account in n8n, and the link takes effect at the next sign-in.

| Command | Effect |
| --- | --- |
| `n8n-users list` | Every account: email, role, user ID of the identity provider, waiting link, last sign-in through the proxy that passed the groups |
| `n8n-users link <email> <username> [--days <n>]` | The next sign-in of `<username>` within `<n>` days, 1 to 365, default 7, links the account `<email>` to that user; an account with a user ID stays as it is, and a username another account waits for is refused |
| `n8n-users unlink <email>` | The account belongs to no user of the identity provider any more, and its API keys and MCP tokens stop working, until a new link and sign-in |

`n8n-users` opens the database of n8n with the settings of the container, so it runs in the container of n8n, as `docker exec` does.

### API keys and MCP tokens

n8n learns the groups of a user only from the identity headers of the proxy. An API key or an MCP token reaches n8n without them, from a script or a container that calls n8n directly. So every API key and MCP token of an account works only while the account:

- belongs to a user of the identity provider,
- is not disabled, and
- has signed in through the proxy with groups that grant access within `N8N_AUTH_SIGN_IN_MAX_AGE`, default `8h`.

A request through the proxy with the identity headers of a user in no group, or of a user the sign-in refuses, ends that sign-in at once, so the keys of that account stop working at once as well. A request through the proxy on the public API or the MCP server gets the check of the groups of its identity headers, and no cookie. A refused key gets the answer of n8n to a wrong key, 401, and the log of n8n names the account and the reason.

Limitation: a key that only reaches n8n directly keeps working after its user left the groups, until the next request of that user through the proxy or until `N8N_AUTH_SIGN_IN_MAX_AGE` has passed since the last sign-in, whichever comes first. The value of `N8N_AUTH_SIGN_IN_MAX_AGE` sets that time; an account whose keys run unattended for longer signs in through the proxy within it.

### Changes of the groups

The outpost keeps the groups of a user from the sign-in at Authentik for the validity of the access token of the proxy provider, `access_token_validity`, by default one hour (`hours=1`); after that it signs the user in at Authentik again and sends the new groups. n8n checks the groups the outpost sends at every request after `N8N_AUTH_RECHECK_SECONDS`. A change of the groups in Authentik thus reaches n8n within `access_token_validity` plus `N8N_AUTH_RECHECK_SECONDS`. The end-to-end test with `access_token_validity` set to one minute measured 59 to 61 seconds from the change through the API of Authentik to the first answer of n8n with the new groups, for a removal from a group as for a return to it.

### Sessions

The session is the cookie `n8n-auth` that n8n issues at its own sign-in, valid as long as n8n's `N8N_USER_MANAGEMENT_JWT_DURATION_HOURS`, and bound to the browser ID the editor of n8n sends, as at the sign-in form of n8n. The sign-out in n8n ends the cookie, marks the browser with the cookie `n8n-auth-signed-out` for 60 seconds, and opens the sign-in page of n8n, which then leads to `N8N_AUTH_SIGN_OUT_URL`, the sign-out of the Authentik outpost by default; the outpost ends its session and passes on to Authentik. Any other visit of the sign-in page of n8n through the proxy, such as a reload or a bookmark, leads into the editor. With `N8N_AUTH_SIGN_OUT_URL` empty, n8n shows its sign-in page after the sign-out, as without this image. A path in `N8N_AUTH_SIGN_OUT_URL` starts at the root of the host, so where the proxy serves n8n and the outpost below a path, such as `/n8n/`, the path includes it: `/n8n/outpost.goauthentik.io/sign_out`. Behind `http`, n8n needs `N8N_SECURE_COOKIE=false`, as without this image.

The editor loads dozens of files with every page, and each request carries the identity headers. A session that arrives with the same identity headers is checked against its account at most once in `N8N_AUTH_RECHECK_SECONDS`; other groups or another user count as other headers and are checked at once. An account disabled in n8n itself loses its session at once, as n8n refuses the cookie of a disabled account at every request; the page «Access to n8n denied» with its message follows at the next check. A role changed in n8n itself goes back to the role of the groups at the next check.

The sign-in form of n8n refuses every account that belongs to a user of the identity provider, with 403, once the password matched, also for a caller who reaches n8n directly: that user signs in through the identity provider only. An account without a user ID, such as one from before the proxy, keeps the sign-in form until `n8n-users link` and its sign-in through the proxy give it one.

The second factor belongs to Authentik. The image signs in an account that has the two-factor authentication of n8n switched on, as n8n itself checks that factor only at its sign-in form and where it enforces two-factor authentication for everybody, a licensed feature of n8n. Where n8n enforces it, every user is refused with a message that says so.

### Health check

The image reports healthy once n8n answers `/healthz/readiness` with 200, which it does after the sign-in through the proxy is in place. With the sign-in switched on, n8n answers every request but the health check with 503 until then. The health check asks every 30 seconds, every 5 seconds during the first 5 minutes of the start, on the address where n8n listens: `N8N_PORT`, `N8N_LISTEN_ADDRESS`, `N8N_ENDPOINT_HEALTH`, and `https` where `N8N_PROTOCOL` is `https` and `N8N_SSL_KEY` and `N8N_SSL_CERT` are set. Where the sign-in cannot be put in place, n8n stops.

### Volume

- `/home/node/.n8n` holds the database, the encryption key when none is set, and the settings of n8n. Persist it.

The container runs as `node` of the upstream image, uid 1000; the volume must be writable for it. A named volume takes the owner of the image's directory.

### Architectures

The image is built for `linux/amd64` and `linux/arm64`, on the upstream image of the same architecture, which upstream publishes for both.

## Development

```bash
npm run build
npm test
```

The image contract and the end-to-end test build no image under test; they test `mwaeckerlin/n8n` of the last `npm run build`. The end-to-end test builds its test images: Traefik, Authentik and the browser.

`npm test` runs every test with the runner `tests/run.mjs`, which gives each test an ID, runs the npm script `test:<ID>` and records the results in `build/test-journal.json`. A failed test stops none of the others, and the runner fails when one failed:

1. **`docs`** (`tests/docs-contract.sh`): every feature has a test, no test is skipped.
2. **`pipeline`** (`tests/pipeline-contract.sh`): no npm script of the tests builds an image.
3. **`owned`** (`tests/test-owned.sh`): the end-to-end runner removes only the containers, volumes, networks and images of its own run.
4. **`unit`** (the Node.js test runner): the settings and decisions of `app/settings.cjs`, the middleware of `app/sign-in.cjs`, the check of API keys and MCP tokens of `app/keys.cjs`, the command `n8n-users` of `app/users.cjs` and the transactions on the settings of the accounts of `app/database.cjs`, against services that answer as those of n8n.
5. **`image`** (`tests/image-contract.sh`): the user, the internals of n8n the hook uses, the start of upstream, the hook in `EXTERNAL_HOOK_FILES`, the command `n8n-users`, the sign-in off by default, the health check, n8n stopping when the hook of `n8n.ready` fails, and the start stopping on a wrong setting.
6. **`e2e:main`**, **`e2e:groups`**, **`e2e:mutant-network`**, **`e2e:mutant-accounts`** and **`e2e:mutant-groups`** (`tests/run-e2e.sh <range>`): n8n behind Traefik with the forward auth of a real Authentik and its embedded outpost (`tests/e2e/authentik`, the newest Authentik release that GitHub names, its blueprint copied into its image), on networks without internet access, each range on a stack of its own.
   - `main`: Chromium signs in at Authentik as a member of the admin group, who becomes the owner, as a member, as a second admin, who is a member without the licence, and as a user in no group, who is refused; identity headers from outside the trusted network and from n8n itself sign in nobody, the owner setup of n8n is closed, the email of an account with another user ID is refused, webhooks answer without a session behind the forward auth and without it, the sign-out of n8n signs out at the outpost and a later visit of the sign-in page leads into the editor, an account from before the proxy signs in after `n8n-users link` for a user with another email and the sign-in form of n8n refuses it from then on, and an API key and an MCP key work from outside the trusted network until the last sign-in of their owner is older than `N8N_AUTH_SIGN_IN_MAX_AGE`.
   - `groups`: with sessions of the outpost of one minute, a member and the owner are taken out of their group in Authentik and put back during their sessions; the range prints how long each change took to reach n8n.
   - `mutant-network`, `mutant-accounts` and `mutant-groups`: one image per check of the sign-in, with that check taken out (`tests/e2e/mutant`), each on a fresh volume of n8n; the test of the check must fail at its named assertion. `mutant-network` covers the trusted network, the paths without a session, the place of the sign-in and the owner setup, `mutant-accounts` the link of `n8n-users`, the sign-in form and the API keys, and `mutant-groups`, with sessions of the outpost of one minute, the end of the API keys at a refused sign-in.

```bash
npm run test:list                 # the IDs and positions
npm test -- --from unit --to image  # a range, both ends included, by ID or position
npm run test:resume               # only the tests that have not passed on their current inputs
npm test                          # the final run of every test
```

Before it builds the test stack, the end-to-end test asks GitHub for the newest Authentik release, because the Authentik server image carries no tag `latest`. It sends the token in `GITHUB_TOKEN` where the environment holds one, and stops with the address of the request when GitHub does not answer.

GitHub Actions builds the image, runs every test against it in six jobs per architecture, `npm run test:contracts` and the five end-to-end ranges, and publishes it on Docker Hub on every push to the default branch and when the upstream image changed ([.github/workflows/docker.yml](.github/workflows/docker.yml), the reusable workflow of [mwaeckerlin/scratch]), natively for `linux/amd64` and `linux/arm64`, with the tags `latest`, `<version>`, `<YYYYMMDD>` and `<version>-<YYYYMMDD>`. Each build takes the newest `n8nio/n8n`, so the end-to-end test runs against the newest n8n before `latest` moves.

## Internals

### Hook

n8n loads the files of `EXTERNAL_HOOK_FILES` at its start, after its server listens, and calls their hook `n8n.ready` with its server once its routes are registered. At its load, `app/hook.cjs` puts a guard first into the router of n8n, which answers every request but the health check with 503; at `n8n.ready` it puts the middleware of `app/sign-in.cjs` into the router right after n8n's cookie parser, before the REST API, the public API, the MCP server and the editor, installs the check of API keys and MCP tokens of `app/keys.cjs`, replaces `OwnerController.setupOwner` of n8n with the refusal of the owner setup, wraps `AuthController.validateSsoRestrictions`, which the sign-in form of n8n calls once the password matched, with the refusal of the accounts of users of the identity provider, and opens the guard. n8n registers its webhooks, forms, the MCP trigger and the health check before the cookie parser, and they never reach the middleware. A hook of `n8n.ready` that throws stops n8n. For a request from a trusted proxy with the user header, the middleware finds or creates the account, sets its user ID, its role and the time of its last sign-in through the proxy, and issues the session cookie through `AuthService.issueCookie` of n8n, with the browser ID of the editor; it also hands the new cookie to the same request, so n8n authenticates the very request that created it. On the public API and the MCP server it checks the groups and issues no cookie.

`app/keys.cjs` wraps `AuthStrategyRegistry.authenticate` and `AuthStrategyRegistry.buildContextFromToken` of n8n, through which every API key and MCP token of n8n passes, and `McpServerMiddlewareService.settleSecurityContext`, which admits the OAuth tokens of the MCP server; each reloads the account the credential belongs to and refuses it as [API keys and MCP tokens](#api-keys-and-mcp-tokens) describes. `n8n-users` (`app/users.cjs`, `app/database.cjs`) opens the database of n8n with the modules and settings of n8n and writes the user ID, the link and the last sign-in into the settings of the account. Each write of these settings, by the sign-in and by `n8n-users`, reads the account again in a transaction and decides on that read; on PostgreSQL the read locks the row of the account, as n8n locks its own rows there, and `n8n-users` runs its checks and its write in one transaction that locks every account first. Account writes run one at a time in each n8n process, so two first sign-ins make one owner; where a second main instance on the same database made the owner first, the sign-in decides again and creates an account. The owner comes from `OwnershipService.setupOwner`, the accounts from `PersonRepository.createPersonWithProject` with their personal project in one transaction, the user ID in the settings of the account, the roles from `UserService.changeUserRole`. A worker or webhook instance of n8n keeps the sign-in off.

The public hooks interface of n8n registers routes and workflow hooks and sets up the owner, and it offers neither sessions nor other accounts, so the hook uses internals of n8n. `app/internals.cjs` names every internal it uses; `app/check-internals.cjs` runs in the image build and stops it, with the missing internals named, when the n8n of `n8nio/n8n` lacks one. With the sign-in switched on, the same check runs at the start, and n8n stops with the message of the hook when it fails. n8n reports ready on `/healthz/readiness` only after the hook ran.

### Limitations

- An API key or MCP token that reaches n8n directly keeps working after its user left the groups, until the next request of that user through the proxy or the end of `N8N_AUTH_SIGN_IN_MAX_AGE`.
- A caller who reaches n8n directly, from outside the trusted networks, meets n8n as without this image, except that the sign-in form refuses the accounts of users of the identity provider: the sign-in form of n8n signs in an account without a user ID that has a password, such as an account from before the proxy that was never linked, and a session cookie of n8n works there until it expires after `N8N_USER_MANAGEMENT_JWT_DURATION_HOURS`, whatever the groups of its user. Only the network keeps such callers away from n8n, as [Trusted network](#trusted-network) describes.
- The token exchange and the embedded sign-in of n8n, a licensed feature that is off by default, issue sessions without the proxy; they stay off.
- A change of the groups in Authentik reaches n8n only after the access token of the outpost ends, `access_token_validity` of the proxy provider.
- The role admin needs the licence for advanced permissions of n8n, which the community edition lacks.

## Licence

The MIT licence in [LICENSE](LICENSE) covers the files of this repository. n8n itself is licensed under the [Sustainable Use License] of n8n.

[mwaeckerlin/n8n]: https://hub.docker.com/r/mwaeckerlin/n8n "get the image from docker hub"
[n8n]: https://n8n.io
[external hook]: https://docs.n8n.io/deploy/host-n8n/configure-n8n/external-hooks
[environment variables]: https://docs.n8n.io/deploy/host-n8n/configure-n8n/basic-configuration/use-environment-variables/deployment
[Sustainable Use License]: https://github.com/n8n-io/n8n/blob/master/LICENSE.md
[mwaeckerlin/scratch]: https://github.com/mwaeckerlin/scratch
