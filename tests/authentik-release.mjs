// Prints the version of the newest release of Authentik, such as 2026.11.2.
//
// The Authentik server image carries no tag latest, so the end-to-end stack
// builds from the image of the newest release that GitHub names. A token in
// GITHUB_TOKEN raises GitHub's rate limit; without it the request goes out
// anonymously.
//
// Usage: node tests/authentik-release.mjs

const RELEASES = 'https://api.github.com/repos/goauthentik/authentik/releases/latest'

const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'n8n-e2e-authentik-release' }
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`

let tag
try {
  const response = await fetch(RELEASES, { headers, signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`)
  tag = (await response.json()).tag_name
} catch (error) {
  console.error(`GitHub does not name the newest release of Authentik at ${RELEASES}: ${error.message}`)
  process.exit(1)
}

// the releases are tagged version/<version>
const version = String(tag ?? '').split('/').pop()
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`the newest release of Authentik carries the tag ${tag}, which names no version`)
  process.exit(1)
}
console.log(version)
