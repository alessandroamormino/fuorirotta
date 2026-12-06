import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getLiveProvinces, getProvinceDirectory, type ProvinceRef } from "@/lib/coverage/liveRegions";
import { VALID_REGION_SLUGS } from "@/lib/scrapers/regionSlug";
import { serializeEvent } from "@/lib/serializeEvent";
import { Event } from "@/lib/types";
import EventCard from "@/components/EventCard";
import Breadcrumb from "@/components/Breadcrumb";
import CoverageMessage from "@/components/CoverageMessage";
import Footer from "@/components/Footer";
import FollowButton from "@/components/follow/FollowButton";
import { provinceChip } from "@/lib/follows/keys";
import { availableEventsWhere, windowStartToday } from "@/lib/dateWindow";
import { compareByWindowRelevance, TERRITORY_PAGE_EVENT_CAP } from "@/lib/eventOrdering";
import { summarizeTerritory, territoryIntro, territoryDescription, type TerritorySummary } from "@/lib/territorySummary";
import { getTheme } from "@/lib/themePages";
import { ThemeLinks, ThemePage, themeMetadata } from "../themePage";

const BASE_URL = (
	process.env.NEXT_PUBLIC_SITE_URL ||
	process.env.SITE_URL ||
	"https://fuori-rotta.it"
).replace(/\/$/, "");

type ProvincePageData =
	| { regionName: string; province: ProvinceRef; isLive: false; events: Event[] }
	| { regionName: string; province: ProvinceRef; isLive: true; events: Event[]; total: number; summary: TerritorySummary };

// cache() deduplica fra generateMetadata e il componente pagina (stesso
// contratto di app/[regione]/page.tsx e app/eventi/[id]/page.tsx). T-15-03:
// lo slug regione si valida PRIMA di qualunque query, contro l'insieme
// chiuso in memoria — solo dopo si interroga la directory delle province
// (getProvinceDirectory, letta dalla tabella comuni) per verificare che lo
// slug provincia appartenga davvero a QUELLA regione, non a un'altra.
const getProvinceData = cache(
	async (regione: string, provincia: string): Promise<ProvincePageData | null> => {
		const regionName = VALID_REGION_SLUGS.get(regione);
		if (!regionName) return null;

		const directory = await getProvinceDirectory();
		const province = directory.find(
			(p) => p.regionSlug === regione && p.provinceSlug === provincia
		);
		// Una provincia lombarda sotto /puglia/ non e' una pagina spenta, e'
		// un URL sbagliato: notFound(), mai il messaggio di copertura.
		if (!province) return null;

		const liveProvinces = await getLiveProvinces();
		if (!liveProvinces.has(province.provinceCode)) {
			return { regionName, province, isLive: false, events: [] };
		}

		// ROLL-06: eventi canonici DISPONIBILI della provincia (in corso o
		// futuri) nello stesso ordine della lista — stesso contratto della
		// pagina regione, vedi il commento li'.
		const windowStart = windowStartToday();
		// Tetto sulle schede, due passi: vedi il commento di app/[regione]/page.tsx.
		const where = {
			comune: { provinceCode: province.provinceCode },
			canonicalEventId: null,
			...availableEventsWhere(windowStart),
		};
		// Categoria e comune servono solo al riepilogo testuale (lib/territorySummary.ts).
		const slim = await prisma.event.findMany({
			where,
			select: { id: true, dateStart: true, canonicalCategory: true, comune: { select: { name: true } } },
		});
		slim.sort(compareByWindowRelevance(windowStart));
		const rows = await prisma.event.findMany({
			where: { id: { in: slim.slice(0, TERRITORY_PAGE_EVENT_CAP).map((e) => e.id) } },
			include: { comune: { select: { name: true, provinceCode: true } } },
		});
		rows.sort(compareByWindowRelevance(windowStart));

		return {
			regionName,
			province,
			isLive: true,
			events: rows.map(serializeEvent),
			total: slim.length,
			summary: summarizeTerritory(slim),
		};
	}
);

export async function generateMetadata(
	{ params }: { params: Promise<{ regione: string; provincia: string }> }
): Promise<Metadata> {
	const { regione, provincia } = await params;
	// Il secondo segmento e' un tema (/lombardia/sagre) o una provincia (/lombardia/bergamo):
	// nessuno slug di provincia italiana coincide con uno slug tema (lib/themePages.ts).
	if (getTheme(provincia)) return themeMetadata(regione, null, provincia);
	const data = await getProvinceData(regione, provincia);
	if (!data) return { title: "Pagina non trovata" };

	const canonical = `${BASE_URL}/${regione}/${provincia}`;

	// D-11: 200 + noindex per una provincia reale ma non ancora coperta, MAI
	// 404 e MAI redirect — stesso contratto della pagina regione, un livello
	// sotto. Niente "Fuorirotta" nel titolo: RootLayout applica gia' il
	// template "%s | Fuorirotta".
	if (!data.isLive) {
		return {
			title: `${data.province.provinceName} — in arrivo`,
			alternates: { canonical },
			robots: { index: false, follow: true },
		};
	}

	return {
		title: `Eventi in provincia di ${data.province.provinceName}`,
		description: territoryDescription(`in provincia di ${data.province.provinceName}`, data.total, data.summary),
		alternates: { canonical },
	};
}

export default async function ProvinciaPage({
	params,
}: {
	params: Promise<{ regione: string; provincia: string }>;
}) {
	const { regione, provincia } = await params;
	if (getTheme(provincia)) return <ThemePage regione={regione} provincia={null} tema={provincia} />;
	const data = await getProvinceData(regione, provincia);

	// T-15-03: slug regione non ISTAT, o provincia che non appartiene a
	// QUELLA regione -> 404. Mai redirect.
	if (!data) notFound();

	const breadcrumbItems = [
		{ name: "Fuorirotta", href: "/" },
		{ name: data.regionName, href: `/${regione}` },
		{ name: data.province.provinceName },
	];

	// Stesso pattern di escaping di app/eventi/[id]/page.tsx (righe 138-149):
	// JSON.stringify non esegue l'escaping di `<`, e un titolo di evento
	// scrapato ostile potrebbe chiudere il tag <script> in anticipo.
	const breadcrumbLd = {
		"@context": "https://schema.org",
		"@type": "BreadcrumbList",
		itemListElement: [
			{ "@type": "ListItem", position: 1, name: "Fuorirotta", item: BASE_URL },
			{ "@type": "ListItem", position: 2, name: data.regionName, item: `${BASE_URL}/${regione}` },
			{
				"@type": "ListItem",
				position: 3,
				name: data.province.provinceName,
				item: `${BASE_URL}/${regione}/${provincia}`,
			},
		],
	};

	if (!data.isLive) {
		// D-05/D-06: il testo vive in CoverageMessage, un punto solo, riusato
		// identico dalla pagina regione.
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
					<CoverageMessage variant="region-not-covered" title={data.province.provinceName} />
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
					Eventi in provincia di {data.province.provinceName}
				</h1>
				<p className="mt-1 text-muted-foreground">
					{data.total} {data.total === 1 ? "evento in programma" : "eventi in programma"}
				</p>
				<p className="mt-3 max-w-3xl text-foreground-secondary">
					{territoryIntro(`in provincia di ${data.province.provinceName}`, data.summary)}
				</p>
				<div className="mt-4">
					<FollowButton kind="province" followKey={data.province.provinceCode} chip={provinceChip(data.province.provinceName)} />
				</div>
				<ThemeLinks hubPath={`/${regione}/${provincia}`} />
				<div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
					{data.events.map((event) => (
						<EventCard key={event.id} event={event} />
					))}
				</div>
				{data.total > data.events.length && (
					<p className="mt-6 text-sm text-muted-foreground">
						Qui trovi i primi {data.events.length} eventi su {data.total}, dal più vicino nel tempo.
					</p>
				)}
			</main>
			<Footer />
		</>
	);
}
