import type { Metadata } from "next";
import { ThemePage, themeMetadata } from "../../themePage";

type Params = { params: Promise<{ regione: string; provincia: string; tema: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
	const { regione, provincia, tema } = await params;
	return themeMetadata(regione, provincia, tema);
}

export default async function ProvinciaTemaPage({ params }: Params) {
	const { regione, provincia, tema } = await params;
	return <ThemePage regione={regione} provincia={provincia} tema={tema} />;
}
