import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import Link from "next/link";
import { getLiveRegions, getLiveProvinces, getProvinceDirectory, type ProvinceRef } from "@/lib/coverage/liveRegions";
import { VALID_REGION_SLUGS } from "@/lib/scrapers/regionSlug";
import { serializeEvent } from "@/lib/serializeEvent";
import { Event } from "@/lib/types";
import EventCard from "@/components/EventCard";
import Breadcrumb from "@/components/Breadcrumb";
import CoverageMessage from "@/components/CoverageMessage";
import Footer from "@/components/Footer";
import FollowButton from "@/components/follow/FollowButton";
import { regionChip } from "@/lib/follows/keys";
import { availableEventsWhere, windowStartToday } from "@/lib/dateWindow";
import { compareByWindowRelevance, TERRITORY_PAGE_EVENT_CAP } from "@/lib/eventOrdering";
import { summarizeTerritory, territoryIntro, territoryDescription, type TerritorySummary } from "@/lib/territorySummary";
import { ThemeLinks } from "./themePage";

const BASE_URL = (
	process.env.NEXT_PUBLIC_SITE_URL ||
	process.env.SITE_URL ||
	"https://fuori-rotta.it"
).replace(/\/$/, "");

type RegionPageData =
	| { displayName: string; isLive: false; events: Event[] }
	| { displayName: string; isLive: true; events: Event[]; total: number; provinces: ProvinceRef[]; summary: TerritorySummary };

// cache() deduplica fra generateMetadata e il componente pagina (stesso
// pattern di app/eventi/[id]/page.tsx). T-15-03: il controllo dello slug
// contro VALID_REGION_SLUGS e' in memoria, PRIMA di qualunque query — uno
// slug sconosciuto esce con notFound() senza alcun round-trip al database.
const getRegionData = cache(async (regione: string): Promise<RegionPageData | null> => {
	const displayName = VALID_REGION_SLUGS.get(regione);
	if (!displayName) return null;

	const liveRegions = await getLiveRegions();
	if (!liveRegions.has(regione)) {
		return { displayName, isLive: false, events: [] };
	}

	// ROLL-06: eventi canonici DISPONIBILI della regione — in corso o futuri,
	// la regola unica di lib/dateWindow.ts, come lista e mappa. Prima qui era
	// `dateStart >= oggi` (con la mezzanotte UTC, non di Roma): una mostra gia'
	// cominciata spariva da questa pagina mentre la mappa la mostrava.
	// Stesso ordine della lista (lib/eventOrdering.ts): un evento in corso
	// conta da oggi, cosi' in cima non finiscono le mostre aperte da mesi.
	// Tetto TERRITORY_PAGE_EVENT_CAP (lib/eventOrdering.ts): Googlebot legge
	// solo i primi 2 MB di HTML. Due passi, come lib/follows/feed.ts: prima
	// {id, dateStart} di tutti, si ordina e si tagliano i primi N, poi righe
	// intere solo per quelli.
	const windowStart = windowStartToday();
	const where = { region: regione, canonicalEventId: null, ...availableEventsWhere(windowStart) };
	const [slim, liveProvinces, directory] = await Promise.all([
		// Categoria e comune servono solo al riepilogo testuale (lib/territorySummary.ts).
		prisma.event.findMany({
			where,
			select: { id: true, dateStart: true, canonicalCategory: true, comune: { select: { name: true } } },
		}),
		getLiveProvinces(),
		getProvinceDirectory(),
	]);
	slim.sort(compareByWindowRelevance(windowStart));
	const rows = await prisma.event.findMany({
		where: { id: { in: slim.slice(0, TERRITORY_PAGE_EVENT_CAP).map((e) => e.id) } },
		include: { comune: { select: { name: true, provinceCode: true } } },
	});
	// Ordine totale (chiave clampata, pareggio per id): riapplicarlo ridà l'ordine del primo passo.
	rows.sort(compareByWindowRelevance(windowStart));

	// Province vive di QUESTA regione (le stesse in sitemap): i link interni
	// puntano solo a hub indicizzabili.
	const provinces = directory
		.filter((p) => p.regionSlug === regione && liveProvinces.has(p.provinceCode))
		.sort((a, b) => a.provinceName.localeCompare(b.provinceName, "it"));

	return {
		displayName,
		isLive: true,
		events: rows.map(serializeEvent),
		total: slim.length,
		provinces,
		summary: summarizeTerritory(slim),
	};
});

export async function generateMetadata(
	{ params }: { params: Promise<{ regione: string }> }
): Promise<Metadata> {
	const { regione } = await params;
	const data = await getRegionData(regione);
	if (!data) return { title: "Pagina non trovata" };

	const canonical = `${BASE_URL}/${regione}`;

	// D-11: 200 + noindex per una regione reale ma non ancora coperta, MAI
	// 404 e MAI redirect — l'URL resta stabile prima e dopo l'accensione.
	// Niente "Fuorirotta" nel titolo: RootLayout applica gia' il template
	// "%s | Fuorirotta" (app/layout.tsx), altrimenti il nome duplicherebbe.
	if (!data.isLive) {
		return {
			title: `${data.displayName} — in arrivo`,
			alternates: { canonical },
			robots: { index: false, follow: true },
		};
	}

	return {
		title: `Eventi in ${data.displayName}`,
		description: territoryDescription(`in ${data.displayName}`, data.total, data.summary),
		alternates: { canonical },
	};
}

export default async function RegionePage({
	params,
}: {
	params: Promise<{ regione: string }>;
}) {
	const { regione } = await params;
	const data = await getRegionData(regione);

	// T-15-03: slug non appartenente all'insieme chiuso ISTAT -> 404.
	if (!data) notFound();

	const breadcrumbItems = [
		{ name: "Fuorirotta", href: "/" },
		{ name: data.displayName },
	];

	// Stesso pattern di escaping di app/eventi/[id]/page.tsx (righe 138-149) e
	// di app/[regione]/[provincia]/page.tsx, un livello piu' corto: solo Home
	// -> regione.
	const breadcrumbLd = {
		"@context": "https://schema.org",
		"@type": "BreadcrumbList",
		itemListElement: [
			{ "@type": "ListItem", position: 1, name: "Fuorirotta", item: BASE_URL },
			{ "@type": "ListItem", position: 2, name: data.displayName, item: `${BASE_URL}/${regione}` },
		],
	};

	if (!data.isLive) {
		// D-05/D-06: il testo vive in CoverageMessage, un punto solo, riusato
		// identico dalla pagina provincia.
		return (
			<>
				<main className="mx-auto max-w-3xl px-4 py-16">
					<script
						type="application/ld+json"
						dangerouslySetInnerHTML={{
							__html: JSON.stringify(breadcrumbLd).replace(/</g, "\\u003c"),
						}}
					/>
					<Breadcrumb items={breadcrumbItems} />
					<CoverageMessage variant="region-not-covered" title={data.displayName} />
				</main>
				<Footer />
			</>
		);
	}

	return (
		<>
			<main className="mx-auto max-w-6xl px-4 py-8">
				<script
					type="application/ld+json"
					dangerouslySetInnerHTML={{
						__html: JSON.stringify(breadcrumbLd).replace(/</g, "\\u003c"),
					}}
				/>
				<Breadcrumb items={breadcrumbItems} />
				<h1 className="font-display text-2xl font-semibold text-foreground">
					Eventi in {data.displayName}
				</h1>
				<p className="mt-1 text-muted-foreground">
					{data.total} {data.total === 1 ? "evento in programma" : "eventi in programma"}
				</p>
				<p className="mt-3 max-w-3xl text-foreground-secondary">
					{territoryIntro(`in ${data.displayName}`, data.summary)}
				</p>
				<div className="mt-4">
					<FollowButton kind="region" followKey={regione} chip={regionChip(data.displayName)} />
				</div>
				<ThemeLinks hubPath={`/${regione}`} />
				{data.provinces.length > 0 && (
					<nav id="province" aria-label="Province" className="mt-6">
						<h2 className="font-display text-lg font-semibold text-foreground">Province</h2>
						<ul className="mt-2 flex flex-wrap gap-x-5">
							{data.provinces.map((p) => (
								<li key={p.provinceCode}>
									<Link
										href={`/${p.regionSlug}/${p.provinceSlug}`}
										className="inline-flex min-h-11 items-center text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									>
										{p.provinceName}
									</Link>
								</li>
							))}
						</ul>
					</nav>
				)}
				<div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
					{data.events.map((event) => (
						<EventCard key={event.id} event={event} />
					))}
				</div>
				{data.total > data.events.length && (
					<p className="mt-6 text-sm text-muted-foreground">
						Qui trovi i primi {data.events.length} eventi su {data.total}, dal più vicino nel tempo.
						{data.provinces.length > 0 && (
							<>
								{" "}Per gli altri,{" "}
								<a href="#province" className="underline hover:text-foreground">
									scegli una provincia
								</a>
								.
							</>
						)}
					</p>
				)}
			</main>
			<Footer />
		</>
	);
}
