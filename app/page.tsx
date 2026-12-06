import { prisma } from "@/lib/prisma";
import { Event } from "@/lib/types";
import { serializeEvent } from "@/lib/serializeEvent";
import { composeEvent, groupMembersByCanonical } from "@/lib/dedup/compose";
import type { Metadata } from "next";
import HomeClient from "./HomeClient";
import { availableEventsWhere, windowStartToday } from "@/lib/dateWindow";
import { getLiveRegions } from "@/lib/coverage/liveRegions";
import { VALID_REGION_SLUGS } from "@/lib/scrapers/regionSlug";

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL || "https://fuori-rotta.it").replace(/\/$/, "");

export const revalidate = 300; // Rivalidate ogni 5 minuti

// Titolo: vale il default del layout, solo "Fuorirotta" (scelta del titolare).
// Canonical esplicito, come le pagine regione.
export const metadata: Metadata = {
	alternates: { canonical: "/" },
};

export default async function Home() {
	// Le 12 schede dell'HTML devono essere le STESSE della prima pagina che
	// HomeClient chiede a /api/events senza filtri: disponibili (in corso o
	// futuri, lib/dateWindow.ts) nell'ordine di compareByWindowRelevance, dove
	// un evento conta da max(dateStart, oggi). Prima qui era `dateStart >= oggi`
	// in ordine di data: le mostre in corso mancavano, e la lista cambiava
	// sotto gli occhi al primo fetch.
	//
	// /api/events ordina in JS dopo aver letto TUTTE le righe; qui bastano due
	// query da 12, perche' quell'ordine si spezza in due blocchi: prima gli
	// eventi con chiave = oggi (gia' iniziati, o che iniziano a mezzanotte di
	// oggi) per id, poi quelli che iniziano dopo, per data e id.
	//
	// DEDUP-01: canonicalEventId: null su tutte e tre le query, non su una
	// sola — lista corretta e conteggio gonfio, o viceversa, sarebbe la peggiore
	// delle combinazioni (stesso rischio gia' evitato da /api/events in 10-02).
	const windowStart = windowStartToday();
	const available = { canonicalEventId: null, ...availableEventsWhere(windowStart) };
	// include comune (T-12-04): solo name/provinceCode, mai la riga intera.
	const include = { comune: { select: { name: true, provinceCode: true } } } as const;
	const [fromToday, later, total, liveRegions] = await Promise.all([
		prisma.event.findMany({
			where: { ...available, dateStart: { lte: windowStart } },
			orderBy: { id: "asc" },
			take: 12,
			include,
		}),
		prisma.event.findMany({
			where: { ...available, dateStart: { gt: windowStart } },
			orderBy: [{ dateStart: "asc" }, { id: "asc" }],
			take: 12,
			include,
		}),
		prisma.event.count({ where: available }),
		getLiveRegions(),
	]);
	// Link alle regioni vive (le stesse in sitemap) per il piede della home: il
	// filtro su VALID_REGION_SLUGS scarta slug non ISTAT (es. quello di prova del gate).
	const regionLinks = [...liveRegions]
		.flatMap((slug) => {
			const name = VALID_REGION_SLUGS.get(slug);
			return name ? [{ name, href: `/${slug}` }] : [];
		})
		.sort((a, b) => a.name.localeCompare(b.name, "it"));
	const rawEvents = [...fromToday, ...later].slice(0, 12);

	// DEDUP-04: compone i campi delle 12 schede in evidenza con lo stesso
	// schema a due query gia' usato da /api/events (una query membri per il
	// lotto, mai una per riga). Array vuoto -> nessuna seconda query.
	let composedEvents = rawEvents;
	if (rawEvents.length > 0) {
		const canonicalIds = rawEvents.map((e) => e.id);
		const members = await prisma.event.findMany({
			where: { canonicalEventId: { in: canonicalIds } },
			orderBy: { id: "asc" },
		});
		const membersByCanonical = groupMembersByCanonical(members);
		// `comune` non e' un COMPOSABLE_FIELDS: composeEvent lo lascia sempre
		// invariato dalla riga canonica (spread interno), lo stesso pattern di
		// cast di withComposedFields in app/api/events/route.ts.
		composedEvents = rawEvents.map(
			(e) => composeEvent(e, membersByCanonical.get(e.id) ?? []) as typeof e
		);
	}

	// Decimal e Date non attraversano il confine Server -> Client Component.
	const initialEvents: Event[] = composedEvents.map(serializeEvent);

	// H1 solo per motori di ricerca e lettori di schermo: la home e' un guscio
	// da applicazione a tutto schermo (12-11), un titolo visibile lo romperebbe.
	// Nome del sito nei risultati Google (WebSite) e scheda dell'editore
	// (Organization). Testo statico: nessun campo scrapato, niente escaping.
	const siteLd = {
		"@context": "https://schema.org",
		"@graph": [
			{ "@type": "WebSite", "@id": `${SITE_URL}/#website`, name: "Fuorirotta", url: `${SITE_URL}/`, inLanguage: "it-IT", publisher: { "@id": `${SITE_URL}/#organization` } },
			{ "@type": "Organization", "@id": `${SITE_URL}/#organization`, name: "Fuorirotta", url: `${SITE_URL}/`, logo: `${SITE_URL}/images/logo.svg` },
		],
	};

	return (
		<>
			<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(siteLd) }} />
			<h1 className="sr-only">Eventi, sagre e feste vicino a te</h1>
			<HomeClient initialEvents={initialEvents} initialTotal={total} regionLinks={regionLinks} />
		</>
	);
}
