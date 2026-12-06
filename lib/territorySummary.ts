// Testo introduttivo e meta description delle pagine regione e provincia, ricavati
// dagli eventi gia' letti dalla query leggera della pagina (categoria e comune).
// SEO: una pagina hub con solo titolo + lista e' contenuto sottile; due frasi
// costruite dai dati reali la rendono diversa da ogni altra e utile a chi legge.

export type SummaryRow = { canonicalCategory: string; comune: { name: string } | null };

export type TerritorySummary = {
	/** Le categorie piu' frequenti (senza "Altro"), al massimo 3, in minuscolo per la prosa. */
	topCategories: string[];
	/** I comuni con piu' eventi, al massimo 3. */
	topComuni: string[];
};

function topKeys(counts: Map<string, number>, n: number): string[] {
	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "it"))
		.slice(0, n)
		.map(([k]) => k);
}

export function summarizeTerritory(rows: SummaryRow[]): TerritorySummary {
	const cats = new Map<string, number>();
	const comuni = new Map<string, number>();
	for (const r of rows) {
		if (r.canonicalCategory && r.canonicalCategory !== "Altro") {
			cats.set(r.canonicalCategory, (cats.get(r.canonicalCategory) ?? 0) + 1);
		}
		if (r.comune?.name) comuni.set(r.comune.name, (comuni.get(r.comune.name) ?? 0) + 1);
	}
	return {
		topCategories: topKeys(cats, 3).map((c) => c.toLowerCase()),
		topComuni: topKeys(comuni, 3),
	};
}

/** "a", "a e b", "a, b e c". */
export function joinIt(items: string[]): string {
	if (items.length <= 1) return items.join("");
	return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}

/** Introduzione visibile, sotto la riga "N eventi in programma" (che il conteggio lo dice gia').
 * `place` e' gia' declinato: "in Lombardia", "in provincia di Bergamo". */
export function territoryIntro(place: string, s: TerritorySummary): string {
	const Place = place.charAt(0).toUpperCase() + place.slice(1);
	const parts: string[] = [];
	if (s.topCategories.length) parts.push(`${Place} trovi soprattutto ${s.topCategories.join(", ")}.`);
	if (s.topComuni.length > 1) parts.push(`I comuni con più appuntamenti sono ${joinIt(s.topComuni)}.`);
	parts.push("Date, luoghi e mappa si aggiornano ogni giorno dalle fonti ufficiali.");
	return parts.join(" ");
}

/** Meta description: numero, categorie e comuni, sotto i 160 caratteri quando possibile. */
export function territoryDescription(place: string, total: number, s: TerritorySummary): string {
	// Le categorie contengono gia' "e" ("sagre e feste"): fra loro solo virgole.
	const what = s.topCategories.length ? s.topCategories.join(", ") : "sagre, feste e manifestazioni";
	const where = s.topComuni.length ? ` a ${joinIt(s.topComuni)}` : "";
	const full = `${total} eventi ${place}: ${what}${where} e altri. Date, luoghi e mappa, aggiornati ogni giorno.`;
	return full.length <= 160 ? full : `${total} eventi ${place}: ${what}. Date, luoghi e mappa, aggiornati ogni giorno.`;
}

// Self-check: `npx tsx lib/territorySummary.ts`
if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
	const s = summarizeTerritory([
		{ canonicalCategory: "Sagre e feste", comune: { name: "Bergamo" } },
		{ canonicalCategory: "Sagre e feste", comune: { name: "Clusone" } },
		{ canonicalCategory: "Altro", comune: { name: "Bergamo" } },
		{ canonicalCategory: "Arte e cultura", comune: null },
	]);
	const assert = (c: boolean, m: string) => {
		if (!c) {
			console.error("FAIL:", m);
			process.exit(1);
		}
	};
	assert(JSON.stringify(s.topCategories) === JSON.stringify(["sagre e feste", "arte e cultura"]), "categorie, Altro escluso");
	assert(JSON.stringify(s.topComuni) === JSON.stringify(["Bergamo", "Clusone"]), "comuni per frequenza");
	assert(joinIt(["a", "b", "c"]) === "a, b e c", "joinIt tre");
	assert(joinIt(["a"]) === "a", "joinIt uno");
	assert(territoryIntro("in Lombardia", s).startsWith("In Lombardia trovi soprattutto sagre e feste, arte e cultura."), "intro con maiuscola");
	assert(territoryIntro("in Lombardia", { topCategories: [], topComuni: [] }) === "Date, luoghi e mappa si aggiornano ogni giorno dalle fonti ufficiali.", "intro senza dati");
	assert(territoryDescription("in Lombardia", 10, s).length <= 160, "description corta");
	console.log("territorySummary: ok");
}
