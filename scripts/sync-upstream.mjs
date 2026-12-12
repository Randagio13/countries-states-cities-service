#!/usr/bin/env node
/**
 * Re-syncs src/data/*.json from the upstream Countries States Cities Database.
 *
 * The bundled data is a *reshaped* subset of upstream, not a copy: field names,
 * field selection and one derived field differ. That mapping used to live only
 * in whoever ran it by hand, which is why the data sat unchanged from January
 * 2023 to now while upstream shipped a release every 2-4 weeks. It lives here
 * instead, so a sync is `pnpm sync:data` and a diff to review.
 *
 * Mapping rules, each verified against the shipped data at the time of writing
 * (5308/5308 states, 250/250 countries):
 *
 *   country.phone_code  <- upstream `phonecode`
 *   state.state_code    <- upstream `iso2`        (exact match on all 5308)
 *   state.is_region     <- upstream `type === 'region'` (exact match on all 515)
 *   state.translations  <- upstream translations, NARROWED to `it`
 *
 * That last one is deliberate and is documented in src/types.ts: upstream now
 * carries ~19 locales per state, which the bundle budget does not. Countries
 * keep every locale; states keep Italian only and fall back to the canonical
 * name elsewhere. Widening it is a bundle-size decision, not a sync decision.
 *
 * Coordinates are written through verbatim as upstream strings; the rounding to
 * 4dp and the columnar packing of cities are optimize-data.js's job, which runs
 * after this script.
 *
 * Usage:
 *   pnpm sync:data                  # newest upstream release that ships cities
 *   pnpm sync:data --tag v3.2       # a specific release
 *   pnpm sync:data --dry-run        # report the delta, write nothing
 *
 * Needs a large heap: the upstream cities export is ~190 MB of JSON. The
 * `sync:data` script sets it; calling node directly does not.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const UPSTREAM = 'dr5hn/countries-states-cities-database'
const CITIES_ASSET = 'json-cities.json.gz'

const here = dirname(fileURLToPath(import.meta.url))
const dataDir = resolve(here, '../src/data')
const lockPath = resolve(here, 'upstream.lock.json')

const argv = process.argv.slice(2)
const dryRun = argv.includes('--dry-run')
const wantedTag = (() => {
  const i = argv.indexOf('--tag')
  return i === -1 ? undefined : argv[i + 1]
})()

const sha256 = buf => createHash('sha256').update(buf).digest('hex')

async function api(path) {
  const headers = { accept: 'application/vnd.github+json' }
  // Anonymous works but burns a 60/hour shared quota; CI always has a token.
  if (process.env.GITHUB_TOKEN) {
    headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  }
  const res = await fetch(`https://api.github.com/repos/${UPSTREAM}${path}`, {
    headers,
  })
  if (!res.ok) {
    throw new Error(`GitHub API ${path} -> ${res.status} ${res.statusText}`)
  }
  return res.json()
}

async function download(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} -> ${res.status} ${res.statusText}`)
  return Buffer.from(await res.arrayBuffer())
}

/**
 * Picks the release to sync from.
 *
 * Not every upstream release carries the cities export, so "latest release" is
 * not a safe answer on its own: resolving to one without the asset would fail
 * halfway through, after already rewriting countries and states.
 */
async function resolveRelease() {
  const releases = await api('/releases?per_page=30')
  const hasCities = r => r.assets?.some(a => a.name === CITIES_ASSET)

  if (wantedTag) {
    const match = releases.find(r => r.tag_name === wantedTag)
    if (!match) throw new Error(`release ${wantedTag} not in the last 30`)
    if (!hasCities(match)) {
      throw new Error(`release ${wantedTag} ships no ${CITIES_ASSET}`)
    }
    return match
  }

  const newest = releases.find(hasCities)
  if (!newest) throw new Error(`no recent release ships ${CITIES_ASSET}`)
  return newest
}

const mapCountry = c => ({
  id: c.id,
  name: c.name,
  iso3: c.iso3,
  iso2: c.iso2,
  numeric_code: c.numeric_code,
  phone_code: c.phonecode,
  capital: c.capital,
  currency: c.currency,
  currency_symbol: c.currency_symbol,
  tld: c.tld,
  native: c.native,
  region: c.region,
  subregion: c.subregion,
  timezones: c.timezones,
  translations: c.translations,
  latitude: c.latitude,
  longitude: c.longitude,
  emoji: c.emoji,
  emojiU: c.emojiU,
})

const mapState = s => {
  const mapped = {
    id: s.id,
    name: s.name,
    state_code: s.iso2,
    country_code: s.country_code,
    country_id: s.country_id,
    latitude: s.latitude,
    longitude: s.longitude,
    is_region: s.type === 'region',
  }
  const it = s.translations?.it
  if (it) mapped.translations = { it }
  return mapped
}

const mapCity = c => ({
  id: c.id,
  name: c.name,
  state_id: c.state_id,
  state_code: c.state_code,
  country_id: c.country_id,
  country_code: c.country_code,
  latitude: c.latitude,
  longitude: c.longitude,
})

/** City ids currently shipped, read out of the packed file before it is replaced. */
function shippedCityIds() {
  const path = `${dataDir}/cities.json`
  if (!existsSync(path)) return new Set()
  const current = JSON.parse(readFileSync(path, 'utf8'))
  const rows = Array.isArray(current) ? current : current.data
  return new Set(rows.map(row => (Array.isArray(row) ? row[0] : row.id)))
}

function reportIdDelta(label, before, after) {
  const added = [...after].filter(id => !before.has(id))
  const removed = [...before].filter(id => !after.has(id))
  console.log(
    `  ${label}: ${before.size} -> ${after.size} ` +
      `(+${added.length} / -${removed.length})`
  )
  return { added: added.length, removed: removed.length }
}

const release = await resolveRelease()
const tag = release.tag_name
console.log(`upstream ${UPSTREAM} @ ${tag} (published ${release.published_at})`)

const rawUrl = f =>
  `https://raw.githubusercontent.com/${UPSTREAM}/${tag}/json/${f}`

const [countriesRaw, statesRaw, citiesGz] = await Promise.all([
  download(rawUrl('countries.json')),
  download(rawUrl('states.json')),
  download(
    release.assets.find(a => a.name === CITIES_ASSET).browser_download_url
  ),
])

const sources = {
  'json/countries.json': {
    bytes: countriesRaw.length,
    sha256: sha256(countriesRaw),
  },
  'json/states.json': { bytes: statesRaw.length, sha256: sha256(statesRaw) },
  [CITIES_ASSET]: { bytes: citiesGz.length, sha256: sha256(citiesGz) },
}

const countries = JSON.parse(countriesRaw.toString('utf8')).map(mapCountry)
const states = JSON.parse(statesRaw.toString('utf8')).map(mapState)
// shortcut: cities upstream files with no state (e.g. EH since v6.x, which has
// no states) are dropped, since the packed format needs one; support a null
// state_code if users ask for them.
const cities = JSON.parse(gunzipSync(citiesGz).toString('utf8'))
  .map(mapCity)
  .filter(c => {
    if (c.state_code != null) return true
    console.warn(
      `  skipping stateless city ${c.id} ${c.name} (${c.country_code})`
    )
    return false
  })

// A city whose (country_code, state_code) pair does not resolve would be
// silently mis-assigned by the columnar packing, so refuse the sync instead of
// shipping it. specs/data-integrity.spec.ts asserts the same property on the
// packed output; this is the earlier, clearer failure.
const stateKeys = new Set(states.map(s => `${s.country_code}:${s.state_code}`))
const orphans = cities.filter(
  c => !stateKeys.has(`${c.country_code}:${c.state_code}`)
)
if (orphans.length > 0) {
  const sample = orphans
    .slice(0, 5)
    .map(c => `${c.id} ${c.name} (${c.country_code}:${c.state_code})`)
  throw new Error(
    `${orphans.length} cities resolve to no state; refusing to sync.\n  ` +
      sample.join('\n  ')
  )
}

const previous = existsSync(lockPath)
  ? JSON.parse(readFileSync(lockPath, 'utf8'))
  : undefined

console.log('delta vs shipped data:')
const citiesBefore = shippedCityIds()
reportIdDelta('cities', citiesBefore, new Set(cities.map(c => c.id)))
console.log(
  `  countries: ${previous?.counts?.countries ?? '?'} -> ${countries.length}`
)
console.log(`  states: ${previous?.counts?.states ?? '?'} -> ${states.length}`)
console.log(
  `  states carrying an Italian translation: ` +
    `${states.filter(s => s.translations).length}`
)

if (dryRun) {
  console.log('\n--dry-run: nothing written')
  process.exit(0)
}

writeFileSync(`${dataDir}/countries.json`, JSON.stringify(countries))
writeFileSync(`${dataDir}/states.json`, JSON.stringify(states))
writeFileSync(`${dataDir}/cities.json`, JSON.stringify(cities))

const optimize = spawnSync(
  process.execPath,
  ['--max-old-space-size=8192', resolve(here, 'optimize-data.js')],
  { stdio: 'inherit' }
)
if (optimize.status !== 0) {
  throw new Error(`optimize-data.js exited with ${optimize.status}`)
}

// Deliberately free of timestamps and of the delta reported above: the sync
// workflow opens a PR when this file changes, so anything that differs run to
// run would mean a PR every week whether or not upstream moved. What data is
// bundled belongs here; when it was fetched is what git is for.
writeFileSync(
  lockPath,
  `${JSON.stringify(
    {
      upstream: `https://github.com/${UPSTREAM}`,
      license: 'ODbL-1.0',
      attribution:
        'Data by Countries States Cities Database ' +
        `https://github.com/${UPSTREAM} | ODbL v1.0`,
      tag,
      released_at: release.published_at,
      counts: {
        countries: countries.length,
        states: states.length,
        cities: cities.length,
      },
      sources,
    },
    null,
    2
  )}\n`
)

console.log(`\nwrote src/data/*.json and scripts/upstream.lock.json @ ${tag}`)
