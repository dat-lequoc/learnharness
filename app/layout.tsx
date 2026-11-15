import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { readThemeBoot } from "@/src/server";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

export const viewport: Viewport = {
	themeColor: "#141414",
};

export const metadata: Metadata = {
	title: "Learning Harness",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
	manifest: "/manifest.webmanifest",
	appleWebApp: {
		capable: true,
		title: "LearnHarness",
		statusBarStyle: "black-translucent",
	},
	icons: {
		icon: [
			{ url: "/favicon.ico", sizes: "any" },
			{ url: "/icon.svg", type: "image/svg+xml" },
			{ url: "/icon-192.png", sizes: "192x192", type: "image/png" },
			{ url: "/icon-512.png", sizes: "512x512", type: "image/png" },
		],
		apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
	},
};

const BASE_API_SCRIPT = `(function(){try{var m=localStorage.getItem("lh-theme-mode");var l=m==="light"||(m==="system"&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches);if(l){document.documentElement.classList.remove("dark");document.documentElement.classList.add("light")}}catch(e){}var B=typeof location==="object"&&location.pathname.indexOf("/ports/p/3480")===0?"/ports/p/3480":"";if(B){window.TURBOPACK_CHUNK_BASE_PATH=B+"/_next/";try{var h=window.history;if(h&&h.pushState&&h.replaceState){var oP=h.pushState.bind(h),oR=h.replaceState.bind(h);var fx=function(u){if(typeof u==="string"&&u.charAt(0)==="/"&&u.charAt(1)!=="/"&&u.indexOf(B)!==0)return B+(u==="/"?"":u);return u};h.pushState=function(s,t,u){return oP(s,t,fx(u))};h.replaceState=function(s,t,u){return oR(s,t,fx(u))}}}catch(e){}}function fix(u){return B&&typeof u==="string"&&/^\\/(api|worklets|siwc|_next|chat)\\b/.test(u)&&u.indexOf(B)!==0?B+u:u}var f=window.fetch;if(f)window.fetch=function(i,init){if(B&&typeof i==="object"&&i&&typeof i.url==="string"){try{var p=new URL(i.url,location.origin);if(p.origin===location.origin&&p.pathname.indexOf(B)!==0){return f.call(this,new Request(B+p.pathname+p.search,i),init)}}catch(e){}}return f.call(this,fix(i),init)};var ES=window.EventSource;if(typeof ES==="function"){var NES=function(u,c){return new ES(fix(u),c)};NES.prototype=ES.prototype;NES.CONNECTING=ES.CONNECTING;NES.OPEN=ES.OPEN;NES.CLOSED=ES.CLOSED;window.EventSource=NES}if(typeof AudioWorklet==="function"&&AudioWorklet.prototype&&AudioWorklet.prototype.addModule){var am=AudioWorklet.prototype.addModule;AudioWorklet.prototype.addModule=function(u,o){return am.call(this,fix(u),o)}}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	await connection();
	const { appearance, theme, vars } = readThemeBoot();
	return (
		<html
			lang="en"
			className={`${theme.mode} ${ui.variable} ${prose.variable}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<head>
				<script dangerouslySetInnerHTML={{ __html: BASE_API_SCRIPT }} />
			</head>

			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</body>
		</html>
	);
}
