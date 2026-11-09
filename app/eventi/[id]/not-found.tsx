import NextLink from "next/link";

// Risposta 404 di /eventi/[id] (page.tsx chiama notFound()): stesso testo dello
// stato "Evento non trovato" di EventDetailClient.
export default function EventNotFound() {
	return (
		<div className="min-h-screen bg-muted">
			<div className="mx-auto max-w-7xl px-8 py-24 text-center">
				<h1
					className="mb-2 font-display text-lg font-semibold text-foreground"
					style={{ letterSpacing: "var(--tracking-display)" }}
				>
					Evento non trovato
				</h1>
				<p className="mb-5 text-sm text-muted-foreground">
					Il link potrebbe essere scaduto o l&apos;evento è stato rimosso dalla fonte.
				</p>
				<NextLink
					href="/"
					className="inline-flex min-h-12 items-center justify-center rounded-pill bg-surface px-5 font-medium text-foreground"
					style={{ boxShadow: "inset 0 0 0 1px var(--border-soft)" }}
				>
					Torna agli eventi
				</NextLink>
			</div>
		</div>
	);
}
