import type { MetadataRoute } from "next";
import { prisma } from "@/lib/prisma";
import { getLiveRegions, getLiveProvinces, getProvinceDirectory } from "@/lib/coverage/liveRegions";
import { isIndexable, themeCounts } from "@/lib/themePages";

// Force dynamic rendering to avoid database queries during build
export const dynamic = 'force-dynamic';
// Cache the sitemap for 1 hour
export const revalidate = 3600;

// Fase 27.2.1 (egress): con force-dynamic il revalidate sopra non vale e ogni
// passaggio di un crawler rileggeva ~4.000 eventi (query n. 1 per chiamate in
// pg_stat_statements). Una copia per processo, rifatta al massimo ogni ora.
// ponytail: cache in memoria del processo; con piu' repliche ognuna ha la sua.
const SITEMAP_TTL_MS = 60 * 60 * 1000;
let cached: { at: number; data: Promise<MetadataRoute.Sitemap> } | undefined;

export default function sitemap(): Promise<MetadataRoute.Sitemap> {
	if (!cached || Date.now() - cached.at > SITEMAP_TTL_MS) {
		const data = buildSitemap();
		cached = { at: Date.now(), data };
		data.catch(() => {
			if (cached?.data === data) cached = undefined;
		});
	}
	return cached.data;
}

async function buildSitemap(): Promise<MetadataRoute.Sitemap> {
	const baseUrl = getBaseUrl();

	// Limita la sitemap a un numero ragionevole per evitare risposte troppo grandi.
	// Includiamo eventi recenti/futuri (ultimo mese + futuri).
	const from = new Date();
	from.setDate(from.getDate() - 30);

	// DEDUP-01: solo id canonici. Un URL verso una riga membro finirebbe su un
	// redirect 307 (D-15) e metterebbe l'URL indicizzato in contraddizione col
	// canonical dichiarato dalla pagina stessa.
	const events = await prisma.event.findMany({
		select: {
			id: true,
			dateStart: true,
		},
		where: {
			dateStart: {
				gte: from,
			},
			canonicalEventId: null,
			// Stessa regola della pagina (app/eventi/[id]/page.tsx): senza
			// descrizione e' noindex, e un URL in sitemap con noindex e' un segnale
			// contraddittorio. description resta fuori dal select (egress invariato).
			// ponytail: guarda la descrizione della riga canonica, non quella composta
			// con i membri: una canonica senza descrizione propria ma con un membro che
			// ce l'ha resta indicizzabile ma fuori sitemap (errore innocuo). Una
			// descrizione fatta solo di tag resta in sitemap con la pagina noindex
			// (non osservato): se servisse, normalizzare a null negli adattatori.
			NOT: [{ description: null }, { description: "" }],
		},
		orderBy: {
			dateStart: "asc",
		},
		// Google accetta 50.000 URL per sitemap: il tetto storico di 5.000
		// tagliava fuori gli eventi piu' lontani (5.000 esatti il 2026-10-31).
		// ponytail: un file solo; oltre ~45.000 eventi futuri serve un indice di sitemap.
		take: 45000,
	});

	// ROLL-05/D-10: solo le regioni sopra la stessa soglia di copertura di
	// lib/coverage/liveRegions.ts entrano in sitemap — nessuna soglia
	// duplicata qui. Ordinate alfabeticamente per slug: due chiamate
	// consecutive su dati invariati devono produrre lo stesso documento
	// (un Set non garantisce un ordine stabile fra chiamate).
	const liveRegionSlugs = [...(await getLiveRegions())].sort((a, b) => a.localeCompare(b));

	// D-10: stessa soglia di lib/coverage/liveRegions.ts, un livello piu'
	// sotto — nessuna soglia duplicata qui. getProvinceDirectory() esclude
	// gia' i quattro codici provincia sardi aboliti nel 2016 (15-RESEARCH.md
	// Pitfall 4): un codice abolito non compare MAI fra le voci provincia,
	// anche se avesse eventi sopra soglia, perche' non e' mai nella directory
	// da cui questa mappa legge. Ordinate regione poi provincia, entrambe
	// alfabetiche (stesso motivo delle regioni sopra: due chiamate
	// consecutive su dati invariati devono produrre lo stesso documento).
	const [liveProvinceCodes, provinceDirectory, counts] = await Promise.all([
		getLiveProvinces(),
		getProvinceDirectory(),
		themeCounts(),
	]);
	const liveProvinceEntries = provinceDirectory
		.filter((province) => liveProvinceCodes.has(province.provinceCode))
		.sort(
			(a, b) =>
				a.regionSlug.localeCompare(b.regionSlug) ||
				a.provinceSlug.localeCompare(b.provinceSlug)
		);

	// Pagine tema (lib/themePages.ts): solo sopra soglia e solo su territori vivi
	// (sotto, la pagina e' noindex o 404). Ordine stabile per chiave.
	const livePaths = new Set([
		...liveRegionSlugs,
		...liveProvinceEntries.map((p) => `${p.regionSlug}/${p.provinceSlug}`),
	]);
	const themePaths = [...counts.entries()]
		.filter(([key, n]) => isIndexable(n) && livePaths.has(key.slice(0, key.lastIndexOf("/"))))
		.map(([key]) => key)
		.sort();

	// Niente lastModified: updatedAt cambia a ogni passaggio dello scraper anche
	// senza modifiche (6.218 URL su 8.543 "modificati oggi" il 2026-12-06), e un
	// lastmod sempre nuovo insegna a Google a ignorarlo. Meglio nessun segnale.
	// ponytail: per riaverlo serve una data di modifica vera del contenuto
	// (confronto dei campi in saveEvents), non updatedAt.
	return [
		{
			url: `${baseUrl}/`,
			changeFrequency: "daily",
			priority: 1,
		},
		// Pagine legali (ACCT-04): statiche, indicizzabili, pubbliche anche con
		// l'accesso spento.
		{
			url: `${baseUrl}/privacy`,
			changeFrequency: "monthly",
			priority: 0.2,
		},
		{
			url: `${baseUrl}/cookie`,
			changeFrequency: "monthly",
			priority: 0.2,
		},
		...events.map((event) => ({
			url: `${baseUrl}/eventi/${event.id}`,
			changeFrequency: "daily" as const,
			priority: 0.7,
		})),
		...liveRegionSlugs.map((slug) => ({
			url: `${baseUrl}/${slug}`,
			changeFrequency: "daily" as const,
			priority: 0.6,
		})),
		...liveProvinceEntries.map((province) => ({
			url: `${baseUrl}/${province.regionSlug}/${province.provinceSlug}`,
			changeFrequency: "daily" as const,
			priority: 0.5,
		})),
		...themePaths.map((path) => ({
			url: `${baseUrl}/${path}`,
			changeFrequency: "daily" as const,
			priority: 0.5,
		})),
	];
}

function getBaseUrl() {
	const raw =
		process.env.NEXT_PUBLIC_SITE_URL ||
		process.env.SITE_URL ||
		"https://fuori-rotta.it";
	return raw.replace(/\/$/, "");
}
