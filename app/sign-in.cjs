'use strict';
// The middleware of the sign-in through a trusted proxy. A request from a
// trusted proxy that carries the user header gets n8n's own session cookie for
// the account of that user, created at the first sign-in; on the public API
// and the MCP server it gets the check of its groups and no cookie. Every
// other request passes unchanged. The services of n8n come in as an argument.
// Beside the middleware: the guard that answers 503 until the middleware is in
// place, the closed owner setup of n8n, and its sign-in form closed for the
// accounts of users of the identity provider.

const crypto = require('node:crypto');
const {
  UID_SETTING,
  LINK_SETTING,
  VERIFIED_SETTING,
  trustedPeer,
  localAddresses,
  headerValue,
  groupsOf,
  groupRole,
  validEmail,
  splitName,
  accountView,
  accountAction,
  verifyInterval,
  isSessionless,
  escapeHtml,
} = require('./settings.cjs');

const PREFIX = 'n8n-auth:';
// the most identities the middleware remembers as checked
const RECENT_LIMIT = 10000;
// the header the editor of n8n sends with its browser ID
const BROWSER_ID_HEADER = 'browser-id';
const SIGN_IN_PAGE = '/signin';
// the cookie that the sign-out of n8n sets for the sign-in page that follows it
const SIGNED_OUT_COOKIE = 'n8n-auth-signed-out';
const SIGNED_OUT_SECONDS = 60;
const START_MESSAGE = 'n8n starts the sign-in through the proxy and answers once it is in place';
const OWNER_SETUP_CLOSED = Symbol.for('n8n-auth.owner-setup');
const SIGN_IN_FORM_CLOSED = Symbol.for('n8n-auth.sign-in-form');

class SignInError extends Error {}

function randomPassword() {
  return crypto.randomBytes(32).toString('base64url');
}

// the token AuthService.issueCookie wrote into the Set-Cookie header
function issuedToken(res, cookieName) {
  const prefix = `${cookieName}=`;
  const cookie = [res.getHeader('set-cookie') ?? []]
    .flat()
    .map(String)
    .filter((entry) => entry.startsWith(prefix))
    .pop();
  if (!cookie) throw new SignInError(`AuthService.issueCookie set no cookie ${cookieName}`);
  return decodeURIComponent(cookie.slice(prefix.length).split(';')[0]);
}

function refuse(req, res, message) {
  console.warn(`${PREFIX} refused ${req.method} ${req.path}: ${message}`);
  res.status(403);
  if (req.method === 'GET' && req.accepts(['json', 'html']) === 'html') {
    res
      .type('html')
      .send(
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>n8n: access denied</title></head>` +
          `<body><h1>Access to n8n denied</h1><p>${escapeHtml(message)}</p></body></html>`,
      );
  } else {
    res.json({ status: 'error', message });
  }
}

// The page of n8n the sign-in page leads to: the path in its parameter
// redirect where that is a path of n8n, otherwise the start page. The address
// is relative, so it stays below the path under which the proxy serves n8n.
function editorTarget(url) {
  let wanted = null;
  try {
    wanted = new URL(String(url ?? ''), 'http://n8n.invalid').searchParams.get('redirect');
  } catch {
    wanted = null;
  }
  return wanted && /^\/(?![/\\])[^\s\\]*$/.test(wanted) ? `.${wanted}` : './';
}

// The guard from the load of the hook to n8n.ready: every request but the
// health check gets 503 until open is set.
function createStartGuard(health) {
  const guard = { open: false };
  guard.handle = function n8nAuthStartGuard(req, res, next) {
    if (guard.open || isSessionless(req.path, health)) {
      next();
      return;
    }
    res.status(503).json({ status: 'error', message: START_MESSAGE });
  };
  return guard;
}

// The owner setup of n8n, whatever path reaches it, answers 403: n8n makes its
// owner from the first member of an admin group who signs in through the proxy.
function closeOwnerSetup(OwnerController, adminGroups) {
  const controller = OwnerController.prototype;
  if (controller[OWNER_SETUP_CLOSED]) return;
  const message = `n8n makes its owner from the first member of ${adminGroups.join(', ')} who signs in through the proxy, so the owner setup of n8n is closed.`;
  controller.setupOwner = async function closedOwnerSetup(req, res) {
    refuse(req, res, message);
  };
  controller[OWNER_SETUP_CLOSED] = true;
}

// The sign-in form of n8n refuses an account that belongs to a user of the
// identity provider, with 403: that user signs in through the proxy only. n8n
// calls validateSsoRestrictions once the password matched, so a wrong
// password keeps the answer of n8n. Forbidden: ForbiddenError of n8n.
function closeSignInForm(AuthController, Forbidden) {
  const controller = AuthController.prototype;
  if (controller[SIGN_IN_FORM_CLOSED]) return;
  const { validateSsoRestrictions } = controller;
  controller.validateSsoRestrictions = function signInFormClosed(person, email) {
    if (accountView(person)?.uid) {
      console.warn(`${PREFIX} refused the sign-in form of n8n for ${person.email}, which belongs to a user of the identity provider`);
      throw new Forbidden(`The n8n account ${person.email} belongs to a user of the identity provider, who signs in through the identity provider, so the sign-in form of n8n refuses it.`);
    }
    return validateSsoRestrictions.call(this, person, email);
  };
  controller[SIGN_IN_FORM_CLOSED] = true;
}

// n8n: { auth, sessions, ownership, users, accounts, license, mfa, persons, passwords } of internals.cjs
// configuration: the result of settings() in settings.cjs
// prefixes: the paths n8n serves without a session, of sessionlessPrefixes()
// keyed: the paths of the public API and the MCP server, of keyedPrefixes()
// logout: the path of the sign-out of n8n, of logoutPath()
// local, now: the addresses of this container and the clock, replaced in the unit tests
function createSignIn({ n8n, cookieName, prefixes, keyed = [], logout, configuration, local = localAddresses, now = Date.now }) {
  const { headers, networks, separator, adminGroups, memberGroups, recheckSeconds, maxAgeMs, signOutUrl } = configuration;
  const allowed = [...adminGroups, ...memberGroups].join(', ') || '(no group is set)';
  const admins = adminGroups.join(', ');
  const interval = verifyInterval(maxAgeMs);

  // one writer at a time, so two first sign-ins never both claim the owner
  let queue = Promise.resolve();
  function serialized(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }

  // the identities whose session this middleware checked, and the user IDs
  // whose refusal it recorded, with the time the entry expires; the editor
  // loads dozens of files with every page
  const recent = new Map();
  function remember(key) {
    if (!recheckSeconds) return;
    const time = now();
    if (recent.size >= RECENT_LIMIT) {
      for (const [entry, expiry] of recent) if (expiry <= time) recent.delete(entry);
      if (recent.size >= RECENT_LIMIT) recent.clear();
    }
    recent.set(key, time + recheckSeconds * 1000);
  }
  function checked(key) {
    const expiry = recent.get(key);
    if (expiry === undefined) return false;
    if (expiry > now()) return true;
    recent.delete(key);
    return false;
  }

  // The account of the user ID. A user ID without an account gets the account
  // that n8n-users link named for its username, whatever email that account
  // has, and otherwise the account with its email.
  async function findAccount({ uid, username, email }) {
    return (
      (await n8n.accounts.findByUid(uid)) ?? (await n8n.accounts.findByLink(username)) ?? (await n8n.persons.findByEmailWithRole(email))
    );
  }

  async function decide(identity, role) {
    const person = await findAccount(identity);
    const action = accountAction({
      role,
      uid: identity.uid,
      username: identity.username,
      account: accountView(person),
      hasOwner: person ? true : await n8n.ownership.hasInstanceOwner(),
      adminLicensed: n8n.license.isAdvancedPermissionsLicensed(),
      adminGroups,
      mfaEnforced: await n8n.mfa.isMFAEnforced(),
      now: now(),
    });
    return { person, action };
  }

  // the account gets the user ID, and the link that named it ends
  async function bind(person, uid) {
    await n8n.accounts.updateSettings(person.id, { [UID_SETTING]: uid, [LINK_SETTING]: null });
  }

  async function apply(identity, role, again) {
    const { person, action } = await decide(identity, role);
    const { email, firstName, lastName, uid, username } = identity;
    if (action.refuse) return { refuse: action.refuse };
    if (action.setupOwner) {
      try {
        await n8n.ownership.setupOwner({ email, firstName, lastName, password: randomPassword() });
      } catch (error) {
        // another n8n main instance on the same database made its owner first
        if (again || !(await n8n.ownership.hasInstanceOwner())) throw error;
        return await apply(identity, role, true);
      }
      const owner = await n8n.persons.findByEmailWithRole(email);
      if (!owner) throw new SignInError(`n8n made ${email} its owner, and then found no account ${email}`);
      await bind(owner, uid);
      console.log(`${PREFIX} ${email} signed in first as a member of ${admins} and owns this n8n`);
    } else if (action.create) {
      const password = await n8n.passwords.hash(randomPassword());
      const account = { email, firstName, lastName, password, role: { slug: action.create }, settings: { [UID_SETTING]: uid } };
      await n8n.users.getManager().transaction(async (trx) => await n8n.persons.createPersonWithProject(account, trx));
      console.log(`${PREFIX} created the account ${email} with the role ${action.create}`);
    } else {
      if (action.bind) {
        await bind(person, uid);
        console.log(`${PREFIX} the account ${person.email} belongs to the user ID ${uid} of ${username} at the identity provider now, as n8n-users link named`);
      }
      if (action.change) {
        await n8n.users.changeUserRole(person, { newRoleName: action.change });
        console.log(`${PREFIX} ${person.email} has the role ${action.change} now, after ${person.role.slug}`);
      }
    }
    const signedIn = await n8n.accounts.findByUid(uid);
    if (!signedIn) throw new SignInError(`n8n stored no account with the user ID ${uid} of ${email}`);
    return { person: signedIn };
  }

  async function settle(identity, role) {
    const first = await decide(identity, role);
    if (first.action.refuse) return { refuse: first.action.refuse };
    if (first.action.keep) return { person: first.person };
    return await serialized(() => apply(identity, role, false));
  }

  // the last sign-in through the proxy that passed the groups, which API keys
  // and MCP tokens need where n8n learns of no groups; recorded once in the
  // interval, checked again on the settings the write reads
  function verifiedLately(settings) {
    const last = Date.parse(settings?.[VERIFIED_SETTING] ?? '');
    return Number.isFinite(last) && now() - last >= 0 && now() - last < interval;
  }
  async function verify(person) {
    if (verifiedLately(person.settings)) return;
    await n8n.accounts.updateSettings(person.id, (settings) => (verifiedLately(settings) ? null : { [VERIFIED_SETTING]: new Date(now()).toISOString() }));
  }

  // a refused user ID loses the sign-in its API keys and MCP tokens need
  const revokedKey = (uid) => JSON.stringify(['revoked', uid]);
  async function revoke(uid) {
    const key = revokedKey(uid);
    if (checked(key)) return;
    const person = await n8n.accounts.findByUid(uid);
    const ended =
      person && accountView(person).verifiedAt && (await n8n.accounts.updateSettings(person.id, (settings) => (settings[VERIFIED_SETTING] ? { [VERIFIED_SETTING]: null } : null)));
    if (ended) {
      console.log(`${PREFIX} the API keys and MCP tokens of ${person.email} need a sign-in through the proxy that passes the groups again`);
    }
    remember(key);
  }

  // the cookie holds the session of the account, bound to the browser ID of
  // the request where the request sends one, as at the sign-in form of n8n
  async function holdsSession(token, person, browserId) {
    if (!token) return false;
    try {
      if ((await n8n.auth.validateCookieToken(token)).id !== person.id) return false;
    } catch {
      return false;
    }
    return !browserId || n8n.sessions.browserIdOf(token) === n8n.sessions.hashBrowserId(browserId);
  }

  return async function n8nAuthSignIn(req, res, next) {
    const username = headerValue(req.headers, headers.user);
    if (!username || isSessionless(req.path, prefixes) || !trustedPeer(req.socket?.remoteAddress, networks, local())) {
      next();
      return;
    }
    try {
      const path = String(req.path).toLowerCase();
      const isKeyed = isSessionless(path, keyed);
      const email = headerValue(req.headers, headers.email)?.toLowerCase();
      const uid = headerValue(req.headers, headers.uid);
      const groupsText = headerValue(req.headers, headers.groups);
      const name = headerValue(req.headers, headers.name);
      const browserId = headerValue(req.headers, BROWSER_ID_HEADER);
      const token = req.cookies?.[cookieName];
      // The sign-out of n8n ends its cookie and opens the sign-in page of n8n,
      // which then leads to the sign-out of the identity provider; any other
      // visit of the sign-in page leads into the editor.
      const signInPage = Boolean(signOutUrl) && req.method === 'GET' && path === SIGN_IN_PAGE;
      if (signOutUrl && req.method === 'POST' && path === logout) {
        res.cookie(SIGNED_OUT_COOKIE, '1', { httpOnly: true, maxAge: SIGNED_OUT_SECONDS * 1000, sameSite: 'lax', secure: Boolean(req.secure), path: '/' });
      }
      if (signInPage && !token && req.cookies?.[SIGNED_OUT_COOKIE]) {
        res.clearCookie(SIGNED_OUT_COOKIE, { path: '/' });
        console.log(`${PREFIX} ${username} signed out of n8n and goes to ${signOutUrl}`);
        res.redirect(302, signOutUrl);
        return;
      }
      const proceed = () => {
        if (signInPage) res.redirect(302, editorTarget(req.originalUrl ?? req.url));
        else next();
      };
      const identityKey = (session) => JSON.stringify([isKeyed ? 'keyed' : session, username, email, uid, groupsText, name, browserId ?? '']);
      if ((isKeyed || token) && checked(identityKey(token))) {
        proceed();
        return;
      }
      if (!validEmail(email)) {
        refuse(req, res, `The identity provider sent no valid email address for ${username}, so n8n can neither find nor create the account.`);
        return;
      }
      if (!uid) {
        refuse(req, res, `The identity provider sent no user ID for ${username} in the header ${headers.uid}, so n8n cannot tell whose account ${email} is.`);
        return;
      }
      const role = groupRole(groupsOf(groupsText, separator), adminGroups, memberGroups);
      if (!role) {
        await revoke(uid);
        refuse(req, res, `${username} is a member of none of the groups that grant access to n8n: ${allowed}. An administrator of the identity provider adds the membership.`);
        return;
      }
      const { firstName, lastName } = splitName(name, username);
      const result = await settle({ email, firstName, lastName, uid, username }, role);
      if (result.refuse) {
        await revoke(uid);
        refuse(req, res, result.refuse);
        return;
      }
      await verify(result.person);
      recent.delete(revokedKey(uid));
      let session = token;
      if (!isKeyed && !(await holdsSession(token, result.person, browserId))) {
        n8n.auth.issueCookie(res, result.person, false, browserId);
        session = issuedToken(res, cookieName);
        req.cookies = { ...req.cookies, [cookieName]: session };
      }
      remember(identityKey(session));
      proceed();
    } catch (error) {
      console.error(`${PREFIX} the sign-in of ${username} failed: ${error.stack ?? error}`);
      next(error);
    }
  };
}

module.exports = { PREFIX, START_MESSAGE, SIGNED_OUT_COOKIE, SignInError, createSignIn, createStartGuard, closeOwnerSetup, closeSignInForm, editorTarget };
