// Pagine tema (SEO programmatico): /[regione]/[tema] e /[regione]/[provincia]/[tema].
// Un tema e' un filtro sugli eventi DISPONIBILI di un territorio: una categoria,
// la stagione di Natale (dal titolo) o il prossimo weekend. Indicizzata solo
// sopra la soglia di copertura: sotto, la pagina esiste ma e' noindex e fuori
// sitemap (una lista di 3 eventi e' contenuto sottile).
import type { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { allComuni } from "@/lib/comuniCache";
import { COVERAGE_THRESHOLD } from "@/lib/coverage/liveRegions";
import { availableEventsWhere, nextDateStr, romeMidnightUTC, todayInRome, windowStartToday } from "@/lib/dateWindow";
import { istatRegionToSlug } from "@/lib/scrapers/regionSlug";

export type Theme = {
	slug: string;
	/** Titolo della pagina, `place` gia' declinato ("in Lombardia", "in provincia di Bergamo"). */
	title: (place: string) => string;
	/** Etichetta corta per i link "Per tema". */
	label: string;
	/** Le pagine categoria non ripetono "trovi soprattutto <categoria>" nell'introduzione. */
	isCategory: boolean;
	where: () => Prisma.EventWhereInput;
};

const category = (slug: string, name: string, label = name): Theme => ({
	slug,
	label,
	title: (place) => `${label} ${place}`,
	isCategory: true,
	where: () => ({ canonicalCategory: name }),
});

// Dal titolo: le fonti non hanno una categoria "Natale". Radici, non parole intere:
// "natal" prende Natale/natalizio, "presep" presepe/presepi; tedesco per l'Alto Adige.
const NATALE_ROOTS = ["natal", "presep", "christkind", "weihnacht", "adventmarkt", "avvento", "befana"];

/** Il weekend da mostrare: venerdi'-domenica prossimi, o quello in corso da oggi. [from, to) in istanti UTC. */
export function weekendRange(today: string = todayInRome()): { from: Date; to: Date; firstDay: string; lastDay: string } {
	const [y, m, d] = today.split("-").map(Number);
	const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 domenica
	const toFriday = dow === 0 || dow >= 5 ? 0 : 5 - dow;
	let firstDay = today;
	for (let i = 0; i < toFriday; i++) firstDay = nextDateStr(firstDay);
	let lastDay = today;
	const toSunday = dow === 0 ? 0 : 7 - dow;
	for (let i = 0; i < toSunday; i++) lastDay = nextDateStr(lastDay);
	return { from: romeMidnightUTC(firstDay), to: romeMidnightUTC(nextDateStr(lastDay)), firstDay, lastDay };
}

/** "12-14 dicembre", "31 gennaio - 2 febbraio", "7 dicembre" (domenica). */
export function weekendLabel(r: { firstDay: string; lastDay: string }): string {
	const f = (s: string, opts: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", ...opts }).format(new Date(`${s}T12:00:00Z`));
	if (r.firstDay === r.lastDay) return f(r.lastDay, { day: "numeric", month: "long" });
	if (r.firstDay.slice(5, 7) === r.lastDay.slice(5, 7)) return `${f(r.firstDay, { day: "numeric" })}-${f(r.lastDay, { day: "numeric", month: "long" })}`;
	return `${f(r.firstDay, { day: "numeric", month: "long" })} - ${f(r.lastDay, { day: "numeric", month: "long" })}`;
}

export const THEMES: Theme[] = [
	category("sagre", "Sagre e feste"),
	category("musica-spettacolo", "Musica e spettacolo", "Concerti e spettacoli"),
	category("arte-cultura", "Arte e cultura", "Mostre ed eventi culturali"),
	category("fiere-mercati", "Fiere e mercati"),
	category("sport-outdoor", "Sport e outdoor"),
	category("food-wine", "Food & Wine", "Eventi food & wine"),
	{
		slug: "natale",
		label: "Natale e mercatini",
		title: (place) => `Mercatini ed eventi di Natale ${place}`,
		isCategory: false,
		where: () => ({ OR: NATALE_ROOTS.map((r) => ({ title: { contains: r, mode: "insensitive" as const } })) }),
	},
	{
		slug: "weekend",
		label: "Questo weekend",
		title: (place) => `Eventi del weekend ${place}`,
		isCategory: false,
		// Si sovrappone al weekend: comincia prima della fine e finisce dal primo giorno in poi.
		where: () => {
			const { from, to } = weekendRange();
			return { AND: [{ dateStart: { lt: to } }, availableEventsWhere(from)] };
		},
	},
];

const BY_SLUG = new Map(THEMES.map((t) => [t.slug, t]));
export const getTheme = (slug: string): Theme | undefined => BY_SLUG.get(slug);

/** Eventi canonici disponibili del tema, in AND con lo scope del territorio. */
export function themeWhere(theme: Theme, scope: Prisma.EventWhereInput): Prisma.EventWhereInput {
	return { AND: [scope, { canonicalEventId: null }, availableEventsWhere(windowStartToday()), theme.where()] };
}

export const isIndexable = (count: number) => count >= COVERAGE_THRESHOLD;

// Conteggi per sitemap e link "Per tema": chiave "regione/tema" o "regione/provincia/tema".
// Due groupBy per tema (regione, comune -> provincia): niente righe evento, solo conteggi.
// ponytail: cache in memoria del processo per un'ora, come app/sitemap.ts.
const COUNTS_TTL_MS = 60 * 60 * 1000;
let countsCache: { at: number; data: Promise<Map<string, number>> } | undefined;

export function themeCounts(): Promise<Map<string, number>> {
	if (!countsCache || Date.now() - countsCache.at > COUNTS_TTL_MS) {
		const data = loadThemeCounts();
		countsCache = { at: Date.now(), data };
		data.catch(() => {
			if (countsCache?.data === data) countsCache = undefined;
		});
	}
	return countsCache.data;
}

async function loadThemeCounts(): Promise<Map<string, number>> {
	const comuni = new Map((await allComuni()).map((c) => [c.id, c]));
	const counts = new Map<string, number>();
	const add = (key: string, n: number) => counts.set(key, (counts.get(key) ?? 0) + n);
	await Promise.all(
		THEMES.map(async (theme) => {
			const where = themeWhere(theme, {});
			const [byRegion, byComune] = await Promise.all([
				prisma.event.groupBy({ by: ["region"], where: { AND: [where, { region: { not: null } }] }, _count: { _all: true } }),
				prisma.event.groupBy({ by: ["comuneId"], where: { AND: [where, { comuneId: { not: null } }] }, _count: { _all: true } }),
			]);
			for (const r of byRegion) add(`${r.region}/${theme.slug}`, r._count._all);
			for (const r of byComune) {
				const c = comuni.get(r.comuneId as number);
				if (c) add(`${istatRegionToSlug(c.regionName)}/${istatRegionToSlug(c.provinceName)}/${theme.slug}`, r._count._all);
			}
		})
	);
	return counts;
}

// Self-check: `npx tsx lib/themePages.ts` (solo la parte pura, niente database).
if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
	const assert = (c: boolean, m: string) => {
		if (!c) {
			console.error("FAIL:", m);
			process.exit(1);
		}
	};
	const w = (d: string) => weekendRange(d);
	assert(w("2026-12-07").firstDay === "2026-12-11" && w("2026-12-07").lastDay === "2026-12-13", "lunedi' -> weekend successivo");
	assert(w("2026-12-11").firstDay === "2026-12-11" && w("2026-12-11").lastDay === "2026-12-13", "venerdi' -> da oggi");
	assert(w("2026-12-12").firstDay === "2026-12-12" && w("2026-12-12").lastDay === "2026-12-13", "sabato -> da oggi");
	assert(w("2026-12-13").firstDay === "2026-12-13" && w("2026-12-13").lastDay === "2026-12-13", "domenica -> solo oggi");
	assert(w("2026-12-07").to.toISOString() === "2026-12-13T23:00:00.000Z", "fine: lunedi' mezzanotte di Roma");
	assert(weekendLabel(w("2026-12-07")) === "11-13 dicembre", `etichetta: ${weekendLabel(w("2026-12-07"))}`);
	assert(weekendLabel(w("2027-01-28")) === "29-31 gennaio", `etichetta stesso mese: ${weekendLabel(w("2027-01-28"))}`);
	assert(weekendLabel(w("2026-07-29")) === "31 luglio - 2 agosto", `etichetta a cavallo: ${weekendLabel(w("2026-07-29"))}`);
	assert(new Set(THEMES.map((t) => t.slug)).size === THEMES.length, "slug unici");
	console.log("themePages: ok");
}
