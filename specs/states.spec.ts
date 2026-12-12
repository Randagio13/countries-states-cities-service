import { States } from '../src'
import rawStates from '../src/data/states.json'

/**
 * Place names are read out of the bundled data rather than pinned as literals.
 *
 * Upstream renames and re-translates on most releases: the sync to
 * v3.2-export.7 rewrote `Provincia di Agrigento` to `Agrigento` and
 * `Provincia D'Aosta` to `Valle d'Aosta`. A spec that pins those strings turns
 * every data refresh into a red build, which is how this dataset ended up three
 * and a half years stale. What is asserted here is behaviour — filtering,
 * localisation, ordering — against whatever the bundle currently carries.
 */
interface BundledState {
  name: string
  state_code: string
  country_code: string
  is_region: boolean
  translations?: { it?: string }
}

const bundled = rawStates as unknown as BundledState[]
const italianProvinces = bundled.filter(
  state => state.country_code === 'IT' && state.is_region === false
)

/**
 * The Italian name of a province, asserted to actually differ from the
 * canonical one.
 *
 * Upstream now translates most province names to themselves, so pinning a
 * translated value only proves localisation ran while the two still differ.
 * Asserting on a province where they match would leave a spec that keeps
 * passing even if localisation silently stopped being applied.
 */
const localisedName = (state_code: string): string => {
  const state = italianProvinces.find(s => s.state_code === state_code)
  const translated = state?.translations?.it
  expect(translated).toBeDefined()
  expect(translated).not.toBe(state?.name)
  return translated as string
}

describe('States.getStates', () => {
  it('Get all countries', () => {
    const c = States.getStates()
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c[0]?.name).toBe('Badakhshan')
    expect(c.length).toBeGreaterThan(10)
  })
  it('Get all countries with localization', () => {
    const c = States.getStates({
      locale: 'it',
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c[0]?.name).toBe('Badakhshan')
    expect(c.length).toBeGreaterThan(10)
  })
  it('Get states by country_code', () => {
    const c = States.getStates({
      filters: {
        country_code: 'IT',
      },
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c[0]?.name).toBe('Abruzzo')
    expect(c).toHaveLength(129)
  })
  it('Get italians regions and locale', () => {
    const c = States.getStates({
      filters: {
        country_code: 'IT',
        is_region: true,
      },
      locale: 'it',
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c[0]?.name).toBe('Abruzzo')
    expect(c).toHaveLength(15)
  })
  it('Get italians provinces and locale', () => {
    const c = States.getStates({
      filters: {
        country_code: 'IT',
        is_region: false,
      },
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c[0]?.name).toBe('Agrigento')
    expect(c).toHaveLength(114)
  })
  it('Get italians provinces and locale', () => {
    const plain = States.getStates({
      filters: {
        country_code: 'IT',
        is_region: false,
      },
    })
    const c = States.getStates({
      filters: {
        country_code: 'IT',
        is_region: false,
      },
      locale: 'it',
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c).toHaveLength(114)

    // Every name is that province's Italian translation, positionally.
    expect(c.map(state => state.name)).toEqual(
      italianProvinces.map(state => state.translations?.it ?? state.name)
    )
    // And the locale genuinely changed something, so the assertion above is not
    // just comparing the canonical names to themselves.
    expect(c.map(state => state.name)).not.toEqual(
      plain.map(state => state.name)
    )
  })
  it('Get one italian province and locale', () => {
    const c = States.getStates({
      filters: {
        country_code: 'IT',
        is_region: false,
        state_code: 'GE',
      },
      locale: 'it',
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c[0]?.name).toBe(localisedName('GE'))
    expect(c).toHaveLength(1)
  })
  it('Get one italian provinces sort by asc', () => {
    const filters = { country_code: 'IT', is_region: false } as const
    const c = States.getStates({
      filters,
      locale: 'it',
      sort: {
        mode: 'asc',
      },
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c).toHaveLength(114)
    // `asc` leaves the dataset order alone — it is the identity mode.
    expect(c).toEqual(States.getStates({ filters, locale: 'it' }))
  })
  it('Get one italian provinces sort by desc', () => {
    const filters = { country_code: 'IT', is_region: false } as const
    const c = States.getStates({
      filters,
      locale: 'it',
      sort: {
        mode: 'desc',
      },
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c).toHaveLength(114)
    // `desc` reverses the dataset order; it does not sort by name.
    expect(c).toEqual(
      [...States.getStates({ filters, locale: 'it' })].reverse()
    )
  })
  it('Get one italian provinces sort by alphabetic state_code', () => {
    const c = States.getStates({
      filters: {
        country_code: 'IT',
        is_region: false,
      },
      locale: 'it',
      sort: {
        mode: 'alphabetical',
        key: 'state_code',
      },
    })
    expect(c).toBeDefined()
    expect(c[0]).toHaveProperty('name')
    expect(c).toHaveLength(114)

    const firstByCode = [...italianProvinces].sort((a, b) =>
      a.state_code.localeCompare(b.state_code)
    )[0]
    expect(c[0]?.name).toBe(localisedName(firstByCode?.state_code as string))
    // The whole list is ordered, not just its head.
    const codes = c.map(state => state.state_code)
    expect(codes).toEqual([...codes].sort((a, b) => a.localeCompare(b)))
  })
})
