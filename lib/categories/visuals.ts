/**
 * Resa visiva delle 7 categorie canoniche (D-05/D-10, Fase 12).
 *
 * Fonte unica: CANONICAL_CATEGORIES di lib/categories/taxonomy.ts (Fase 11).
 * Non e' una lista da reinventare — il record qui sotto e' tipizzato su
 * CanonicalCategory apposta, cosi' un ottavo nome canonico futuro rompe il
 * type-check invece di scivolare a runtime.
 *
 * Il colore e' esposto come NOME DI TOKEN, mai come esadecimale
 * (npm run check:tokens vieta hex fuori da app/globals.css). Chi rende in
 * JSX lo consuma come style={{ color: "var(--category-sagre)" }} costruito
 * dal nome; chi rende su canvas Mapbox lo legge a runtime con
 * getComputedStyle, come gia' fa readThemeColors() in EventsMap.tsx.
 *
 * Modulo puro: nessun accesso al DOM, sicuro nel bundle client e server —
 * consumato sia da componenti (StatusBadge/CategoryPlaceholder) sia,
 * a partire dal piano 12-03, dai pin della mappa.
 */
import { PartyPopper, Music, Palette, Store, Activity, Wine, Tag, type LucideIcon, type LucideIconData } from 'lucide-react'
import * as partyPopperIcon from 'lucide-react/icons/party-popper'
import * as musicIcon from 'lucide-react/icons/eighth-notes' // music e' un alias senza __iconData
import * as paletteIcon from 'lucide-react/icons/palette'
import * as storeIcon from 'lucide-react/icons/store'
import * as activityIcon from 'lucide-react/icons/activity'
import * as wineIcon from 'lucide-react/icons/wine'
import * as tagIcon from 'lucide-react/icons/tag'
import { CANONICAL_CATEGORIES, FALLBACK_CATEGORY, type CanonicalCategory } from './taxonomy'

export interface CategoryVisual {
  token: string
  Icon: LucideIcon
  /** I tracciati SVG dell'icona, per chi non puo' renderizzare un componente client. */
  iconData: LucideIconData
}

// lucide-react 1: le icone sono componenti client ("use client") e la card OG
// (ImageResponse, lato server) le chiamerebbe come funzioni: errore e risposta
// vuota. I dati SVG li espone lo stesso pacchetto, per icona, sul sottopercorso
// pubblico "lucide-react/icons/*" (campo __iconData, non dichiarato nei tipi).
// ponytail: campo con il trattino basso; se sparisce, la card OG lo dice subito
// (check:event-pages S19).
const data = (m: unknown): LucideIconData => (m as { __iconData: LucideIconData }).__iconData

export const CATEGORY_VISUALS: Record<CanonicalCategory, CategoryVisual> = {
  'Sagre e feste': { token: '--category-sagre', Icon: PartyPopper, iconData: data(partyPopperIcon) },
  'Musica e spettacolo': { token: '--category-musica', Icon: Music, iconData: data(musicIcon) },
  'Arte e cultura': { token: '--category-arte', Icon: Palette, iconData: data(paletteIcon) },
  'Fiere e mercati': { token: '--category-fiere', Icon: Store, iconData: data(storeIcon) },
  'Sport e outdoor': { token: '--category-sport', Icon: Activity, iconData: data(activityIcon) },
  'Food & Wine': { token: '--category-food', Icon: Wine, iconData: data(wineIcon) },
  Altro: { token: '--category-altro', Icon: Tag, iconData: data(tagIcon) },
}

/**
 * Risolve una qualunque stringa di categoria sulla sua resa visiva. Cade
 * sempre su Altro invece di restituire undefined: il segnaposto non deve
 * mai renderizzare vuoto per un valore sconosciuto/legacy.
 */
export function categoryVisual(name: string): CategoryVisual {
  return (CANONICAL_CATEGORIES as readonly string[]).includes(name)
    ? CATEGORY_VISUALS[name as CanonicalCategory]
    : CATEGORY_VISUALS[FALLBACK_CATEGORY]
}
