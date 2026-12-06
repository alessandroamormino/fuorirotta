// Pagine tema (lib/themePages.ts): /[regione]/[tema] e /[regione]/[provincia]/[tema].
// Non e' un file di route: lo importano app/[regione]/[provincia]/page.tsx (quando
// il secondo segmento e' un tema, non una provincia) e app/[regione]/[provincia]/[tema]/page.tsx.
import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getLiveProvinces, getLiveRegions, getProvinceDirectory, type ProvinceRef } from "@/lib/coverage/liveRegions";
import { VALID_REGION_SLUGS } from "@/lib/scrapers/regionSlug";
import { serializeEvent } from "@/lib/serializeEvent";
import { windowStartToday } from "@/lib/dateWindow";
import { compareByWindowRelevance, TERRITORY_PAGE_EVENT_CAP } from "@/lib/eventOrdering";
import { joinIt, summarizeTerritory, territoryIntro } from "@/lib/territorySummary";
import { getTheme, isIndexable, THEMES, themeCounts, themeWhere, weekendLabel, weekendRange } from "@/lib/themePages";
import EventCard from "@/components/EventCard";
import Breadcrumb from "@/components/Breadcrumb";
import Footer from "@/components/Footer";

const BASE_URL = (process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL || "https://fuori-rotta.it").replace(/\/$/, "");

const LINK_CLASS =
	"inline-flex min-h-11 items-center text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type ThemeLink = { href: string; name: string };

// cache(): una lettura sola fra generateMetadata e la pagina.
// Regione o provincia non vive -> null -> 404: una pagina tema di un territorio
// senza eventi non ha niente da dire.
const getThemePageData = cache(async (regione: string, provincia: string | null, tema: string) => {
	const theme = getTheme(tema);
	const regionName = VALID_REGION_SLUGS.get(regione);
	if (!theme || !regionName) return null;

	let province: ProvinceRef | undefined;
	if (provincia) {
		const [directory, live] = await Promise.all([getProvinceDirectory(), getLiveProvinces()]);
		province = directory.find((p) => p.regionSlug === regione && p.provinceSlug === provincia);
		if (!province || !live.has(province.provinceCode)) return null;
	} else if (!(await getLiveRegions()).has(regione)) {
		return null;
	}

	const place = province ? `in provincia di ${province.provinceName}` : `in ${regionName}`;
	const hubPath = province ? `/${regione}/${province.provinceSlug}` : `/${regione}`;
	const scope = province ? { comune: { provinceCode: province.provinceCode } } : { region: regione };

	// Due passi come le pagine hub: {id, data} di tutti, poi righe intere solo per i primi N.
	const windowStart = windowStartToday();
	const [slim, counts, directory, liveProvinces] = await Promise.all([
		prisma.event.findMany({
			where: themeWhere(theme, scope),
			select: { id: true, dateStart: true, canonicalCategory: true, comune: { select: { name: true } } },
		}),
		themeCounts(),
		getProvinceDirectory(),
		getLiveProvinces(),
	]);
	slim.sort(compareByWindowRelevance(windowStart));
	const rows = await prisma.event.findMany({
		where: { id: { in: slim.slice(0, TERRITORY_PAGE_EVENT_CAP).map((e) => e.id) } },
		include: { comune: { select: { name: true, provinceCode: true } } },
	});
	rows.sort(compareByWindowRelevance(windowStart));

	// Link solo verso pagine tema indicizzabili (le stesse della sitemap).
	const otherThemes: ThemeLink[] = THEMES.filter((t) => t !== theme && isIndexable(counts.get(`${hubPath.slice(1)}/${t.slug}`) ?? 0)).map(
		(t) => ({ href: `${hubPath}/${t.slug}`, name: t.label })
	);
	const provinceLinks: ThemeLink[] = province
		? []
		: directory
				.filter((p) => p.regionSlug === regione && liveProvinces.has(p.provinceCode) && isIndexable(counts.get(`${regione}/${p.provinceSlug}/${theme.slug}`) ?? 0))
				.sort((a, b) => a.provinceName.localeCompare(b.provinceName, "it"))
				.map((p) => ({ href: `/${regione}/${p.provinceSlug}/${theme.slug}`, name: p.provinceName }));

	const summary = summarizeTerritory(slim);
	return {
		theme,
		regionName,
		province,
		place,
		hubPath,
		path: `${hubPath}/${theme.slug}`,
		events: rows.map(serializeEvent),
		total: slim.length,
		// Una pagina categoria non ripete "trovi soprattutto <la stessa categoria>".
		summary: theme.isCategory ? { ...summary, topCategories: [] } : summary,
		otherThemes,
		provinceLinks,
	};
});

type ThemePageData = NonNullable<Awaited<ReturnType<typeof getThemePageData>>>;

function heading(d: ThemePageData): string {
	const base = d.theme.title(d.place);
	return d.theme.slug === "weekend" ? `${base}, ${weekendLabel(weekendRange())}` : base;
}

export async function themeMetadata(regione: string, provincia: string | null, tema: string): Promise<Metadata> {
	const d = await getThemePageData(regione, provincia, tema);
	if (!d) return { title: "Pagina non trovata" };
	const where = d.summary.topComuni.length ? ` a ${joinIt(d.summary.topComuni)}` : "";
	const full = `${heading(d)}: ${d.total} ${d.total === 1 ? "evento" : "eventi"}${where} e dintorni. Date, luoghi e mappa, aggiornati ogni giorno.`;
	return {
		title: heading(d),
		description: full.length <= 160 ? full : `${heading(d)}: ${d.total} eventi. Date, luoghi e mappa, aggiornati ogni giorno.`,
		alternates: { canonical: `${BASE_URL}${d.path}` },
		// Sotto soglia la pagina serve a chi ci arriva, non a Google: niente indice, link seguiti.
		...(isIndexable(d.total) ? {} : { robots: { index: false, follow: true } }),
	};
}

function LinkList({ id, title, links }: { id: string; title: string; links: ThemeLink[] }) {
	if (links.length === 0) return null;
	return (
		<nav id={id} aria-label={title} className="mt-6">
			<h2 className="font-display text-lg font-semibold text-foreground">{title}</h2>
			<ul className="mt-2 flex flex-wrap gap-x-5">
				{links.map((l) => (
					<li key={l.href}>
						<Link href={l.href} className={LINK_CLASS}>
							{l.name}
						</Link>
					</li>
				))}
			</ul>
		</nav>
	);
}

/** Link "Per tema" delle pagine hub regione e provincia: solo i temi indicizzabili. */
export async function ThemeLinks({ hubPath }: { hubPath: string }) {
	const counts = await themeCounts();
	const links = THEMES.filter((t) => isIndexable(counts.get(`${hubPath.slice(1)}/${t.slug}`) ?? 0)).map((t) => ({
		href: `${hubPath}/${t.slug}`,
		name: t.label,
	}));
	return <LinkList id="temi" title="Per tema" links={links} />;
}

export async function ThemePage({ regione, provincia, tema }: { regione: string; provincia: string | null; tema: string }) {
	const d = await getThemePageData(regione, provincia, tema);
	if (!d) notFound();

	const crumbs: { name: string; href?: string }[] = [
		{ name: "Fuorirotta", href: "/" },
		{ name: d.regionName, href: `/${regione}` },
		...(d.province ? [{ name: d.province.provinceName, href: d.hubPath }] : []),
		{ name: d.theme.label },
	];
	const breadcrumbLd = {
		"@context": "https://schema.org",
		"@type": "BreadcrumbList",
		itemListElement: crumbs.map((c, i) => ({
			"@type": "ListItem",
			position: i + 1,
			name: c.name,
			item: `${BASE_URL}${c.href ?? d.path}`.replace(/\/$/, ""),
		})),
	};
	const hubName = d.province ? `provincia di ${d.province.provinceName}` : d.regionName;

	return (
		<>
			<main className="mx-auto max-w-6xl px-4 py-8">
				<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd).replace(/</g, "\\u003c") }} />
				<Breadcrumb items={crumbs} />
				<h1 className="font-display text-2xl font-semibold text-foreground">{heading(d)}</h1>
				<p className="mt-1 text-muted-foreground">
					{d.total} {d.total === 1 ? "evento in programma" : "eventi in programma"}
				</p>
				{d.total > 0 && <p className="mt-3 max-w-3xl text-foreground-secondary">{territoryIntro(d.place, d.summary)}</p>}
				{d.total === 0 && (
					<p className="mt-3 max-w-3xl text-foreground-secondary">
						Per ora non ci sono eventi di questo tipo. Guarda{" "}
						<Link href={d.hubPath} className="underline hover:text-foreground">
							tutti gli eventi {d.province ? `in provincia di ${d.province.provinceName}` : `in ${d.regionName}`}
						</Link>
						.
					</p>
				)}
				<LinkList id="province" title="Per provincia" links={d.provinceLinks} />
				<div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
					{d.events.map((event) => (
						<EventCard key={event.id} event={event} />
					))}
				</div>
				{d.total > d.events.length && (
					<p className="mt-6 text-sm text-muted-foreground">
						Qui trovi i primi {d.events.length} eventi su {d.total}, dal più vicino nel tempo.
						{d.provinceLinks.length > 0 && (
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
				<LinkList
					id="temi"
					title={`Altro ${d.province ? "in provincia di " + d.province.provinceName : "in " + d.regionName}`}
					links={[{ href: d.hubPath, name: `Tutti gli eventi in ${hubName}` }, ...d.otherThemes]}
				/>
			</main>
			<Footer />
		</>
	);
}
